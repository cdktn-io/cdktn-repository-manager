/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

module.exports = async ({
  github,
  branchName,
  providerName,
  prTitle,
  fullRepoName,
  mergePullRequest,
}) => {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const url = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  const repo = fullRepoName || `cdktn-provider-${providerName}`;
  const owner = "cdktn-io";

  let data;
  try {
    ({ data } = await github.rest.pulls.create({
      owner,
      repo,
      head: branchName,
      base: "main",
      title: prTitle || "chore(deps): upgrade provider project",
      maintainer_can_modify: true,
      body: `Triggered by ${url}`,
    }));
    console.log(`Created a PR: ${data.html_url}`);
  } catch (err) {
    // A retried create whose first attempt went through gets this 422;
    // carry on with that PR so it still gets labelled.
    if (
      err.status !== 422 ||
      !/A pull request already exists/.test(err.message)
    ) {
      throw err;
    }
    const { data: open } = await github.rest.pulls.list({
      owner,
      repo,
      head: `${owner}:${branchName}`,
      base: "main",
      state: "open",
    });
    if (open.length !== 1) throw err;
    data = open[0];
    console.log(`Using the existing PR: ${data.html_url}`);
  }

  await github.rest.issues.addLabels({
    owner,
    repo,
    issue_number: data.number,
    labels: ["automerge", "auto-approve"],
  });

  if (mergePullRequest) {
    await github.rest.pulls.merge({
      owner,
      repo,
      pull_number: data.number,
    });

    console.log(`Merged PR: ${data.html_url}`);
  }
};
