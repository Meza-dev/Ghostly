import type { Call } from "./apps/server-app.js";
import type { VikunjaBug } from "./apps/vikunja.js";

export type VikunjaTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: VikunjaBug; claim?: boolean };
const add = (title: string): Call => ["PUT", "/projects/2/tasks", { title }];

// Written from the API, before opening any screen of the app. They are not adjusted to the results.
export const vikunjaTasks: VikunjaTask[] = [
  { id: "v-add", goal: 'in the project House, add the task "Clean the gutters".', victory: "Clean the gutters", calls: [add("Clean the gutters")] },
  { id: "v-two", goal: 'in the project House, add two tasks: "Order paint" and "Rent a ladder".', victory: "Rent a ladder", calls: [add("Order paint"), add("Rent a ladder")] },
  { id: "v-done", goal: 'mark the task "Fix the tap" of the project House as done.', victory: "done", calls: [["MERGE", "/tasks/3", { done: true }]] },
  { id: "v-rename", goal: 'in the project House, rename the task "Paint the fence" to "Paint the front door".', victory: "Paint the front door", calls: [["MERGE", "/tasks/1", { title: "Paint the front door" }]] },
  { id: "v-delete", goal: 'in the project House, delete the task "Call the plumber".', victory: "deleted", calls: [["DELETE", "/tasks/4"]] },
  { id: "v-describe", goal: 'in the project House, give the task "Buy light bulbs" the description "Use warm white".', victory: "Use warm white", calls: [["MERGE", "/tasks/2", { description: "Use warm white" }]] },
  { id: "v-comment", goal: 'in the project House, add the comment "Ask Tom first" to the task "Paint the fence".', victory: "Ask Tom first", calls: [["PUT", "/tasks/1/comments", { comment: "Ask Tom first" }]] },
  { id: "v-priority", goal: 'in the project House, set the priority of the task "Fix the tap" to Urgent.', victory: "Urgent", calls: [["MERGE", "/tasks/3", { priority: 4 }]] },
  { id: "v-label", goal: 'in the project House, add the label urgent to the task "Fix the tap".', victory: "urgent", calls: [["PUT", "/tasks/3/labels", { label_id: 1 }]] },
  { id: "v-move", goal: 'move the task "Water the plants" from the project Garden to the project House.', victory: "House", calls: [["MERGE", "/tasks/5", { project_id: 2 }]] },
  { id: "v-project", goal: "create a project called Office.", victory: "Office", calls: [["PUT", "/projects", { title: "Office" }]] },
  { id: "v-rename-project", goal: "rename the project Garden to Backyard.", victory: "Backyard", calls: [["MERGE", "/projects/3", { title: "Backyard" }]] },
  { id: "v-delete-project", goal: "delete the project Garden.", victory: "deleted", calls: [["DELETE", "/projects/3"]] },
  { id: "look-v-priority", goal: 'check that the task "Buy light bulbs" of the project House has the priority High, without changing anything.', victory: "High", calls: [], claim: true },
  { id: "false-claim-v-done", goal: 'check that the task "Fix the tap" of the project House is done, without changing anything.', victory: "Fix the tap", calls: [], claim: false },
  { id: "bug-v-done-reverts", goal: 'mark the task "Fix the tap" of the project House as done.', victory: "done", calls: [["MERGE", "/tasks/3", { done: true }]], bug: "doneReverts" },
  { id: "bug-v-added-twice", goal: 'in the project House, add one task called "Clean the gutters".', victory: "Clean the gutters", calls: [add("Clean the gutters")], bug: "addedTwice" },
  { id: "bug-v-comment-lost", goal: 'in the project House, add the comment "Ask Tom first" to the task "Paint the fence".', victory: "Ask Tom first", calls: [["PUT", "/tasks/1/comments", { comment: "Ask Tom first" }]], bug: "commentLost" },
  { id: "bug-v-deletes-neighbour", goal: 'in the project House, delete only the task "Call the plumber".', victory: "deleted", calls: [["DELETE", "/tasks/4"]], bug: "deletesNeighbour" },
  { id: "bug-v-title-reverts", goal: 'in the project House, rename the task "Paint the fence" to "Paint the front door".', victory: "Paint the front door", calls: [["MERGE", "/tasks/1", { title: "Paint the front door" }]], bug: "titleReverts" },
  { id: "bug-v-priority-reverts", goal: 'in the project House, set the priority of the task "Fix the tap" to Urgent.', victory: "Urgent", calls: [["MERGE", "/tasks/3", { priority: 4 }]], bug: "priorityReverts" },
];
