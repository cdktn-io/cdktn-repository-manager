/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

const fs = require("fs");
const path = require("path");

const v = (key, input) => {
  const match = new RegExp(`${key}:[\\D]*(\\d+(\\.\\d+)*)`).exec(input);
  if (match) return match[1];
  // During cdktf->cdktn transition the old file may still use cdktfVersion
  if (key === "cdktnVersion") {
    const fallback = /cdktfVersion:[\D]*(\d+(\.\d+)*)/.exec(input);
    if (fallback) return fallback[1];
  }
  return null;
};

// The goModuleSplit value in .projenrc.js; null when absent or undefined.
const goModuleSplit = (input) => {
  const match = /^\s*goModuleSplit:\s*(.*?),?\s*$/m.exec(input);
  return match && match[1] !== "undefined" ? match[1] : null;
};

// The structDedup value in .projenrc.js; null when absent or undefined.
const structDedup = (input) => {
  const match = /^\s*structDedup:\s*(.*?),?\s*$/m.exec(input);
  return match && match[1] !== "undefined" ? match[1] : null;
};

const structDedupMode = (value) =>
  /"mode":\s*"(\w+)"/.exec(value)?.[1] ?? value;

const terraformProviderName = (input) =>
  new RegExp(`terraformProvider:\\s("|')(.*)@`).exec(input)[2];

const parse = (version) => {
  if (!version) return { major: 0, minor: 0, patch: 0 };
  const parts = version.split(".");
  return {
    major: Number(parts[0]),
    minor: Number(parts[1]),
    patch: Number(parts[2]),
  };
};

// Keys whose version bumps never break consumers. The jsii compiler only
// builds the package: a jsii 5.9 -> 6.0 build of cdktn-provider-random gave
// identical assembly types and identical emitted JS and .d.ts, so treating a
// jsii major as breaking would force a major release of every provider (and
// a new Go /vN import path) for no API change.
const neverBreaking = new Set(["jsiiVersion"]);

const isBreaking = (key, before, after) => {
  if (neverBreaking.has(key)) return false;
  const bef = parse(v(key, before));
  const aft = parse(v(key, after));
  const majorIncreased = aft.major > bef.major;
  const isDev = aft.major === 0 && bef.major === 0;
  const minorIncreased = aft.minor > bef.minor;
  return majorIncreased || (isDev && minorIncreased);
};

async function getBeforeAndAfterFiles(exec, dir, fileName, isJson) {
  const after = fs.readFileSync(path.join(dir, fileName), "utf8");

  let before;
  try {
    before = (
      await exec.getExecOutput("git", ["show", `HEAD:${fileName}`], {
        cwd: dir,
      })
    ).stdout;
  } catch (e) {
    if (e.message.includes("failed with exit code 128")) {
      console.log(e);
      before = after; // no previous version yet? use the current one as previous
    } else {
      throw e;
    }
  }

  return {
    before: isJson ? JSON.parse(before) : before,
    after: isJson ? JSON.parse(after) : after,
  };
}

module.exports = async ({ core, exec }) => {
  const providerDirectory = path.join(process.env.GITHUB_WORKSPACE, "provider");

  const { before, after } = await getBeforeAndAfterFiles(
    exec,
    providerDirectory,
    ".projenrc.js",
  );
  const { before: beforeVersion, after: afterVersion } =
    await getBeforeAndAfterFiles(
      exec,
      providerDirectory,
      path.join("src", "version.json"),
      true,
    );
  const providerVersions = {
    before: before[Object.keys(beforeVersion)[0]],
    after: after[Object.keys(afterVersion)[0]],
  };

  const results = [
    "terraformProvider",
    "cdktnVersion",
    "constructsVersion",
    "minNodeVersion",
    "jsiiVersion",
  ].map((key) => ({
    key,
    before: v(key, before),
    after: v(key, after),
    breaking: isBreaking(key, before, after),
  }));

  const providerNameChanged = ["terraformProvider"].map((key) => ({
    key,
    before: terraformProviderName(before),
    after: terraformProviderName(after),
    breaking: terraformProviderName(before) !== terraformProviderName(after),
  }));

  // Turning the Go module split on or off changes every resource's Go import
  // path.
  const goModuleSplitChange = {
    before: goModuleSplit(before),
    after: goModuleSplit(after),
  };
  goModuleSplitChange.breaking =
    goModuleSplitChange.before !== goModuleSplitChange.after;

  // Struct dedup removes and retypes generated classes.
  const structDedupChange = {
    before: structDedup(before),
    after: structDedup(after),
  };
  structDedupChange.breaking =
    structDedupChange.before !== structDedupChange.after;

  const hasBreakingChanges = [
    ...results,
    ...providerNameChanged,
    goModuleSplitChange,
    structDedupChange,
  ].some((res) => res.breaking);

  console.log(
    hasBreakingChanges ? "Found breaking changes!" : "No breaking changes.",
  );

  let prefix = `chore(deps)${hasBreakingChanges ? "!" : ""}: update `;

  let commitMessageParts = [];

  const allChanges = [...results];
  allChanges.forEach((res) => {
    console.log(
      `${res.key}: ${res.before} => ${res.after} (${
        res.breaking ? "breaking" : "non-breaking"
      })`,
    );

    if (res.before === res.after) {
      return;
    }

    let name;
    switch (res.key) {
      case "terraformProvider":
        name = `provider version`;
        prefix = `${hasBreakingChanges ? "feat!" : "fix"}: update `;
        break;
      case "cdktnVersion":
        name = `CDKTN version`;
        prefix = `${hasBreakingChanges ? "feat!" : "fix"}: update `;
        break;
      case "constructsVersion":
        name = `constructs version`;
        break;
      case "minNodeVersion":
        name = `minimum Node version`;
        break;
      case "jsiiVersion":
        name = "jsii & typescript version";
        break;
    }

    commitMessageParts.push(`${name} to \`${res.after}\``);
  });

  if (goModuleSplitChange.breaking) {
    prefix = "feat!: update ";
    commitMessageParts.push(
      goModuleSplitChange.after
        ? `Go bindings to per-group modules (\`${goModuleSplitChange.after}\`)`
        : "Go bindings to a single module",
    );
  }

  if (structDedupChange.breaking) {
    prefix = "feat!: update ";
    commitMessageParts.push(
      structDedupChange.after
        ? `struct dedup to \`${structDedupMode(structDedupChange.after)}\``
        : "struct dedup to off",
    );
  }

  if (allChanges.length === 0) {
    commitMessageParts.push("dependencies");
  }

  if (providerNameChanged.before !== providerNameChanged.after) {
    commitMessageParts.push(
      `provider name to \`${providerNameChanged.after}\``,
    );
  }

  if (providerVersions.before !== providerVersions.after) {
    commitMessageParts.push(
      `provider version to \`${providerVersions.after}\``,
    );
  }

  if (commitMessageParts.length === 0) {
    const repo = "cdktn-io/cdktn-repository-manager"; // we could make this dynamic
    let commitHash;
    try {
      commitHash = (
        await exec.getExecOutput("git", ["rev-parse", "--short", "HEAD"], {
          cwd: path.join(process.env.GITHUB_WORKSPACE, "main"),
        })
      ).stdout;
    } catch (e) {
      console.log(e);
    }
    if (commitHash) {
      commitMessageParts.push(`by ${repo}@${commitHash}`);
    }
  }

  if (hasBreakingChanges) {
    core.setOutput("has_breaking_changes", true);
  }

  core.setOutput(
    "commit_message",
    `${prefix} ${commitMessageParts.join(", ")}`.trim(),
  );
};
