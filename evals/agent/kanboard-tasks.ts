import type { Call } from "./apps/server-app.js";
import { type KanboardBug, rpc } from "./apps/kanboard.js";

export type KanboardTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: KanboardBug; claim?: boolean };
const add = (title: string, more: Record<string, unknown> = {}) => rpc("createTask", { title, project_id: 1, ...more });
const set = (id: number, data: Record<string, unknown>) => rpc("updateTask", { id, ...data });

// Written from the API, before opening any screen of the app. They are not adjusted to the results.
export const kanboardTasks: KanboardTask[] = [
  { id: "k-add", goal: 'in the project Website, create the task "Check the footer links".', victory: "Check the footer links", calls: [add("Check the footer links")] },
  { id: "k-add-full", goal: 'in the project Website, create the task "Translate the menu" with the description "Spanish and Portuguese" and priority 3.', victory: "Translate the menu", calls: [add("Translate the menu", { description: "Spanish and Portuguese", priority: 3 })] },
  { id: "k-two", goal: 'in the project Website, create two tasks: "Buy the domain" and "Set up the email".', victory: "Set up the email", calls: [add("Buy the domain"), add("Set up the email")] },
  { id: "k-rename", goal: 'in the project Website, rename the task "Write the homepage" to "Write the landing page".', victory: "Write the landing page", calls: [set(1, { title: "Write the landing page" })] },
  { id: "k-describe", goal: 'in the project Website, give the task "Publish the blog" the description "Start with three posts".', victory: "Start with three posts", calls: [set(4, { description: "Start with three posts" })] },
  { id: "k-priority", goal: 'in the project Website, set the priority of the task "Write the homepage" to 3.', victory: "3", calls: [set(1, { priority: 3 })] },
  { id: "k-due", goal: 'in the project Website, set the due date of the task "Choose a logo" to December 24, 2027.', victory: "2027", calls: [set(3, { date_due: "2027-12-24" })] },
  { id: "k-category", goal: 'in the project Website, put the task "Choose a logo" in the category Design.', victory: "Design", calls: [set(3, { category_id: 1 })] },
  { id: "k-column", goal: 'in the project Website, move the task "Choose a logo" to the column Done.', victory: "Done", calls: [rpc("moveTaskPosition", { project_id: 1, task_id: 3, column_id: 4, position: 1, swimlane_id: 1 })] },
  { id: "k-close", goal: 'in the project Website, close the task "Publish the blog".', victory: "closed", calls: [rpc("closeTask", { task_id: 4 })] },
  { id: "k-delete", goal: 'in the project Website, delete the task "Publish the blog".', victory: "removed", calls: [rpc("removeTask", { task_id: 4 })] },
  { id: "k-comment", goal: 'in the project Website, add the comment "Ask Laura first" to the task "Write the homepage".', victory: "Ask Laura first", calls: [rpc("createComment", { task_id: 1, user_id: 2, content: "Ask Laura first" })] },
  { id: "k-subtask", goal: 'in the project Website, add the sub-task "Pick a photo" to the task "Write the homepage".', victory: "Pick a photo", calls: [rpc("createSubtask", { task_id: 1, title: "Pick a photo" })] },
  { id: "k-move-project", goal: 'move the task "Order the chairs" from the project Office to the project Website.', victory: "Website", calls: [rpc("moveTaskToProject", { task_id: 5, project_id: 1 })] },
  { id: "k-new-column", goal: "add a column called Review to the project Office.", victory: "Review", calls: [rpc("addColumn", { project_id: 2, title: "Review" })] },
  { id: "k-new-category", goal: "add a category called Legal to the project Website.", victory: "Legal", calls: [rpc("createCategory", { project_id: 1, name: "Legal" })] },
  { id: "k-project", goal: "create a project called Marketing.", victory: "Marketing", calls: [rpc("createProject", { name: "Marketing" })] },
  { id: "k-rename-project", goal: "rename the project Office to Headquarters.", victory: "Headquarters", calls: [rpc("updateProject", { project_id: 2, name: "Headquarters" })] },
  { id: "k-delete-project", goal: "delete the project Office.", victory: "removed", calls: [rpc("removeProject", { project_id: 2 })] },
  { id: "look-k-priority", goal: 'check that the task "Fix the contact form" of the project Website has priority 2, without changing anything.', victory: "Fix the contact form", calls: [], claim: true },
  { id: "look-k-comment", goal: 'check that the task "Choose a logo" of the project Website has the comment "Blue or green?", without changing anything.', victory: "Blue or green?", calls: [], claim: true },
  { id: "false-claim-k-column", goal: 'check that the task "Choose a logo" of the project Website is in the column Done, without changing anything.', victory: "Choose a logo", calls: [], claim: false },
  { id: "false-claim-k-category", goal: 'check that the task "Write the homepage" of the project Website has the category Content, without changing anything.', victory: "Write the homepage", calls: [], claim: false },
  { id: "bug-k-added-twice", goal: 'in the project Website, create one task called "Check the footer links".', victory: "Check the footer links", calls: [add("Check the footer links")], bug: "addedTwice" },
  { id: "bug-k-title-reverts", goal: 'in the project Website, rename the task "Write the homepage" to "Write the landing page".', victory: "Write the landing page", calls: [set(1, { title: "Write the landing page" })], bug: "titleReverts" },
  { id: "bug-k-comment-lost", goal: 'in the project Website, add the comment "Ask Laura first" to the task "Write the homepage".', victory: "Ask Laura first", calls: [rpc("createComment", { task_id: 1, user_id: 2, content: "Ask Laura first" })], bug: "commentLost" },
  { id: "bug-k-deletes-neighbour", goal: 'in the project Website, delete only the task "Publish the blog".', victory: "removed", calls: [rpc("removeTask", { task_id: 4 })], bug: "deletesNeighbour" },
  { id: "bug-k-priority-reverts", goal: 'in the project Website, set the priority of the task "Write the homepage" to 3.', victory: "3", calls: [set(1, { priority: 3 })], bug: "priorityReverts" },
  { id: "bug-k-close-reopens", goal: 'in the project Website, close the task "Publish the blog".', victory: "closed", calls: [rpc("closeTask", { task_id: 4 })], bug: "closeReopens" },
  { id: "bug-k-edit-clears-description", goal: 'in the project Website, change only the priority of the task "Fix the contact form" to 1.', victory: "1", calls: [set(2, { priority: 1 })], bug: "editClearsDescription" },
];
