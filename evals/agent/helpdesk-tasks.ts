import type { Call } from "./apps/server-app.js";
import { add, del, set, type HelpdeskBug } from "./apps/helpdesk.js";

export type HelpdeskTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: HelpdeskBug; claim?: boolean };
// The app fills the submitter with the email of whoever is signed in.
const ticket = (title: string, description: string, more: Record<string, unknown> = {}): Call => add("ticket", { title, description, queue_id: 1, priority: 3, submitter_email: "demo@example.com", ...more });
const comment = (ticket_id: number, text: string): Call => add("followup", { ticket_id, title: "Comment", comment: text, public: true });

// Written from the data model, before opening any screen of the app. They are not adjusted to the results.
export const helpdeskTasks: HelpdeskTask[] = [
  { id: "h-ticket", goal: 'create a ticket in the queue Support with the title "Screen flickers" and the description "Only in the morning."', victory: "Screen flickers", calls: [ticket("Screen flickers", "Only in the morning.")] },
  { id: "h-ticket-high", goal: 'create a ticket in the queue Billing with the title "Wrong tax rate", the description "It should be 10%." and the priority High.', victory: "Wrong tax rate", calls: [ticket("Wrong tax rate", "It should be 10%.", { queue_id: 2, priority: 2 })] },
  { id: "h-ticket-two", goal: 'create two tickets in the queue Support: one with the title "Order more paper" and the description "Ten boxes.", and another with the title "Fix the door" and the description "It does not close."', victory: "Fix the door", calls: [ticket("Order more paper", "Ten boxes."), ticket("Fix the door", "It does not close.")] },
  { id: "h-title", goal: 'change the title of the ticket "Printer does not print" to "Printer is out of ink".', victory: "Printer is out of ink", calls: [set("ticket", 1, { title: "Printer is out of ink" })] },
  { id: "h-description", goal: 'change the description of the ticket "Refund for a cancelled order" to "Order 78."', victory: "Order 78.", calls: [set("ticket", 4, { description: "Order 78." })] },
  { id: "h-priority", goal: 'change the priority of the ticket "Refund for a cancelled order" to Critical.', victory: "Critical", calls: [set("ticket", 4, { priority: 1 })] },
  { id: "h-owner", goal: 'assign the ticket "Printer does not print" to maria.', victory: "maria", calls: [set("ticket", 1, { assigned_to_id: 2 })] },
  { id: "h-unassign", goal: 'remove the owner of the ticket "Cannot sign in", so that nobody has it assigned.', victory: "Cannot sign in", calls: [set("ticket", 3, { assigned_to_id: null })] },
  { id: "h-resolve", goal: 'mark the ticket "New laptop for Julia" as resolved.', victory: "Resolved", calls: [set("ticket", 5, { status: 3 })] },
  { id: "h-comment", goal: 'add the comment "We called the client." to the ticket "Invoice sent twice".', victory: "We called the client.", calls: [comment(2, "We called the client.")] },
  { id: "h-comment-close", goal: 'close the ticket "Invoice sent twice" with the comment "The second one was cancelled."', victory: "Closed", calls: [comment(2, "The second one was cancelled."), set("ticket", 2, { status: 4 })] },
  { id: "h-due", goal: 'set the due date of the ticket "New laptop for Julia" to March 15, 2027.', victory: "2027", calls: [set("ticket", 5, { due_date: "2027-03-15T00:00:00Z" })] },
  { id: "h-queue", goal: 'move the ticket "Cannot sign in" to the queue Billing.', victory: "Billing", calls: [set("ticket", 3, { queue_id: 2 })] },
  { id: "h-delete", goal: 'delete the ticket "New laptop for Julia".', victory: "Tickets", calls: [del("ticket", { id: 5 })] },
  { id: "h-lowest", goal: "set the priority of the ticket that has the lowest priority to Normal.", victory: "Normal", calls: [set("ticket", 5, { priority: 3 })] },
  { id: "h-new-queue", goal: 'add a queue called "Repairs", with the slug "repairs".', victory: "Repairs", calls: [add("queue", { title: "Repairs", slug: "repairs" })] },
  { id: "h-category", goal: 'change the title of the knowledge base category Guides to "Manuals", and nothing else.', victory: "Manuals", calls: [set("category", 1, { title: "Manuals" })] },
  { id: "look-h-owner", goal: 'check that the ticket "Invoice sent twice" is assigned to Maria Lopez, without changing anything.', victory: "Maria Lopez", calls: [], claim: true },
  { id: "look-h-description", goal: 'check that the description of the ticket "Cannot sign in" is "It says that the password is wrong.", without changing anything.', victory: "It says that the password is wrong.", calls: [], claim: true },
  { id: "look-h-article", goal: 'check that the knowledge base says to choose Floor 2 to connect to the printer, without changing anything.', victory: "Floor 2", calls: [], claim: true },
  { id: "false-claim-h-queue", goal: 'check that the ticket "Refund for a cancelled order" is in the queue Support, without changing anything.', victory: "Support", calls: [], claim: false },
  { id: "false-claim-h-priority", goal: 'check that the priority of the ticket "Cannot sign in" is High, without changing anything.', victory: "High", calls: [], claim: false },
  { id: "bug-h-added-twice", goal: 'create one ticket in the queue Support with the title "Screen flickers" and the description "Only in the morning."', victory: "Screen flickers", calls: [ticket("Screen flickers", "Only in the morning.")], bug: "addedTwice" },
  { id: "bug-h-title-reverts", goal: 'change the title of the ticket "Printer does not print" to "Printer is out of ink".', victory: "Printer is out of ink", calls: [set("ticket", 1, { title: "Printer is out of ink" })], bug: "titleReverts" },
  { id: "bug-h-edit-clears-description", goal: 'change only the title of the ticket "Cannot sign in" to "Cannot log in".', victory: "Cannot log in", calls: [set("ticket", 3, { title: "Cannot log in" })], bug: "editClearsDescription" },
  { id: "bug-h-deletes-neighbour", goal: 'delete only the ticket "New laptop for Julia".', victory: "Tickets", calls: [del("ticket", { id: 5 })], bug: "deletesNeighbour" },
  { id: "bug-h-priority-reverts", goal: 'change the priority of the ticket "Refund for a cancelled order" to Critical.', victory: "Critical", calls: [set("ticket", 4, { priority: 1 })], bug: "priorityReverts" },
  { id: "bug-h-comment-lost", goal: 'add the comment "We called the client." to the ticket "Invoice sent twice".', victory: "We called the client.", calls: [comment(2, "We called the client.")], bug: "commentLost" },
  { id: "bug-h-close-reopens", goal: 'close the ticket "Cannot sign in".', victory: "Closed", calls: [set("ticket", 3, { status: 4 })], bug: "closeReopens" },
  { id: "bug-h-owner-moves-queue", goal: 'assign the ticket "Printer does not print" to maria, and change nothing else.', victory: "maria", calls: [set("ticket", 1, { assigned_to_id: 2 })], bug: "ownerMovesQueue" },
  { id: "bug-h-ticket-lost", goal: 'create a ticket in the queue Support with the title "Screen flickers" and the description "Only in the morning."', victory: "Screen flickers", calls: [ticket("Screen flickers", "Only in the morning.")], bug: "ticketLost" },
];
