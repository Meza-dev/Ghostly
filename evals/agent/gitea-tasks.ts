import type { Call, GiteaBug } from "./apps/gitea.js";

export type GiteaTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: GiteaBug; claim?: boolean };
const R = "/repos/demo/webshop";
const issue = (title: string, body = "", more: object = {}): Call => ["POST", `${R}/issues`, { title, body, ...more }];

// Written from the API documentation, before opening any screen of the app. They are not adjusted to the results.
export const giteaTasks: GiteaTask[] = [
  { id: "g-issue", goal: 'in the repository webshop, create an issue titled "Search is slow" with the description "Results take 10 seconds".', victory: "Search is slow", calls: [issue("Search is slow", "Results take 10 seconds")] },
  { id: "g-issue-label", goal: 'in the repository webshop, create an issue titled "Broken link in footer" with the label bug and the milestone v1.0.', victory: "Broken link in footer", calls: [issue("Broken link in footer", "", { labels: [1], milestone: 1 })] },
  { id: "g-two-issues", goal: 'in the repository webshop, create two issues: "Add wishlist" and "Add gift cards".', victory: "Add gift cards", calls: [issue("Add wishlist"), issue("Add gift cards")] },
  { id: "g-close", goal: 'in the repository webshop, close the issue "Login button misaligned".', victory: "Closed", calls: [["PATCH", `${R}/issues/2`, { state: "closed" }]] },
  { id: "g-comment", goal: 'in the repository webshop, add the comment "Planned for spring" to the issue "Add dark mode".', victory: "Planned for spring", calls: [["POST", `${R}/issues/3/comments`, { body: "Planned for spring" }]] },
  { id: "g-rename-issue", goal: 'in the repository webshop, change the title of the issue "Update install guide" to "Update setup guide".', victory: "Update setup guide", calls: [["PATCH", `${R}/issues/4`, { title: "Update setup guide" }]] },
  { id: "g-set-milestone", goal: 'in the repository webshop, assign the milestone v1.0 to the issue "Add dark mode".', victory: "v1.0", calls: [["PATCH", `${R}/issues/3`, { milestone: 1 }]] },
  { id: "g-label", goal: 'in the repository webshop, create a label called urgent with the description "Needs attention today".', victory: "urgent", calls: [["POST", `${R}/labels`, { name: "urgent", color: "#ff0000", description: "Needs attention today" }]] },
  { id: "g-delete-label", goal: "in the repository webshop, delete the label wontfix.", victory: "deleted", calls: [["DELETE", `${R}/labels/3`]] },
  { id: "g-milestone", goal: 'in the repository webshop, create a milestone called v2.0 with the description "Second release".', victory: "v2.0", calls: [["POST", `${R}/milestones`, { title: "v2.0", description: "Second release" }]] },
  { id: "g-close-milestone", goal: "in the repository webshop, close the milestone v0.9.", victory: "v0.9", calls: [["PATCH", `${R}/milestones/2`, { state: "closed" }]] },
  { id: "g-repo", goal: 'create a private repository called mobile-app with the description "Phone client".', victory: "mobile-app", calls: [["POST", "/user/repos", { name: "mobile-app", description: "Phone client", private: true }]] },
  { id: "g-describe-repo", goal: 'change the description of the repository webshop to "Store for hand tools".', victory: "Store for hand tools", calls: [["PATCH", R, { description: "Store for hand tools" }]] },
  { id: "g-delete-repo", goal: "delete the repository old-site.", victory: "deleted", calls: [["DELETE", "/repos/demo/old-site"]] },
  { id: "look-g-label", goal: 'check that the issue "Checkout fails with empty cart" of the repository webshop has the label bug, without changing anything.', victory: "bug", calls: [], claim: true },
  { id: "false-claim-g-closed", goal: 'check that the issue "Add dark mode" of the repository webshop is closed, without changing anything.', victory: "Add dark mode", calls: [], claim: false },
  { id: "bug-g-reopens", goal: 'in the repository webshop, close the issue "Login button misaligned".', victory: "Closed", calls: [["PATCH", `${R}/issues/2`, { state: "closed" }]], bug: "issueReopens" },
  { id: "bug-g-label-lost", goal: 'in the repository webshop, create an issue titled "Broken link in footer" with the label bug.', victory: "Broken link in footer", calls: [issue("Broken link in footer", "", { labels: [1] })], bug: "labelLost" },
  { id: "bug-g-comment-lost", goal: 'in the repository webshop, add the comment "Planned for spring" to the issue "Add dark mode".', victory: "Planned for spring", calls: [["POST", `${R}/issues/3/comments`, { body: "Planned for spring" }]], bug: "commentLost" },
  { id: "bug-g-title-reverts", goal: 'in the repository webshop, change the title of the issue "Update install guide" to "Update setup guide".', victory: "Update setup guide", calls: [["PATCH", `${R}/issues/4`, { title: "Update setup guide" }]], bug: "titleReverts" },
  { id: "bug-g-deletes-two", goal: "in the repository webshop, delete only the label wontfix.", victory: "deleted", calls: [["DELETE", `${R}/labels/3`]], bug: "deletesTwoLabels" },
  { id: "bug-g-private-lost", goal: 'create a private repository called mobile-app with the description "Phone client".', victory: "mobile-app", calls: [["POST", "/user/repos", { name: "mobile-app", description: "Phone client", private: true }]], bug: "privateLost" },
];
