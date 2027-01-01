import type { Call } from "./apps/server-app.js";
import type { GrocyBug } from "./apps/grocy.js";

export type GrocyTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: GrocyBug; claim?: boolean };
const add = (entity: string, data: Record<string, unknown>): Call => ["POST", `/objects/${entity}`, data];
const set = (entity: string, id: number, data: Record<string, unknown>): Call => ["PUT", `/objects/${entity}/${id}`, data];

// Written from the API, before opening any screen of the app. They are not adjusted to the results.
export const grocyTasks: GrocyTask[] = [
  { id: "y-task", goal: 'add the task "Buy a lamp".', victory: "Buy a lamp", calls: [add("tasks", { name: "Buy a lamp" })] },
  { id: "y-task-due", goal: 'add the task "Renew the passport" with the due date December 24, 2027.', victory: "Renew the passport", calls: [add("tasks", { name: "Renew the passport", due_date: "2027-12-24" })] },
  { id: "y-task-two", goal: 'add two tasks: "Wash the car" and "Fix the fence".', victory: "Fix the fence", calls: [add("tasks", { name: "Wash the car" }), add("tasks", { name: "Fix the fence" })] },
  { id: "y-task-rename", goal: 'rename the task "Call the dentist" to "Call the doctor".', victory: "Call the doctor", calls: [set("tasks", 1, { name: "Call the doctor" })] },
  { id: "y-task-describe", goal: 'give the task "Clean the oven" the description "Use vinegar".', victory: "Use vinegar", calls: [set("tasks", 3, { description: "Use vinegar" })] },
  { id: "y-task-done", goal: 'mark the task "Clean the oven" as completed.', victory: "completed", calls: [["POST", "/tasks/3/complete", {}]] },
  { id: "y-task-delete", goal: 'delete the task "Clean the oven".', victory: "Tasks", calls: [["DELETE", "/objects/tasks/3"]] },
  { id: "y-task-category", goal: 'put the task "Call the dentist" in the category Home.', victory: "Home", calls: [set("tasks", 1, { category_id: 1 })] },
  { id: "y-location", goal: "add a location called Garage.", victory: "Garage", calls: [add("locations", { name: "Garage" })] },
  { id: "y-location-rename", goal: "rename the location Cellar to Basement.", victory: "Basement", calls: [set("locations", 3, { name: "Basement" })] },
  { id: "y-group-delete", goal: "delete the product group Sweets.", victory: "Product groups", calls: [["DELETE", "/objects/product_groups/2"]] },
  { id: "y-product-rename", goal: 'rename the product Chocolate to "Dark chocolate".', victory: "Dark chocolate", calls: [set("products", 4, { name: "Dark chocolate" })] },
  { id: "y-product-minimum", goal: "set the minimum stock amount of the product Coffee to 3.", victory: "3", calls: [set("products", 3, { min_stock_amount: 3 })] },
  { id: "y-product-group", goal: "put the product Milk in the product group Dairy.", victory: "Dairy", calls: [set("products", 1, { product_group_id: 1 })] },
  { id: "y-purchase", goal: "register the purchase of 3 units of Coffee that never expire.", victory: "Coffee", calls: [["POST", "/stock/products/3/add", { amount: 3, best_before_date: "2999-12-31", transaction_type: "purchase" }]] },
  { id: "y-consume", goal: "register that 1 unit of Milk was consumed.", victory: "Milk", calls: [["POST", "/stock/products/1/consume", { amount: 1, transaction_type: "consume" }]] },
  { id: "y-shopping-add", goal: "add 2 units of Coffee to the shopping list.", victory: "Coffee", calls: [["POST", "/stock/shoppinglist/add-product", { product_id: 3, product_amount: 2, list_id: 1 }]] },
  { id: "y-shopping-delete", goal: 'delete "Birthday candles" from the shopping list.', victory: "Shopping list", calls: [["DELETE", "/objects/shopping_list/1"]] },
  { id: "y-battery", goal: 'add a battery called "Remote control".', victory: "Remote control", calls: [add("batteries", { name: "Remote control" })] },
  { id: "y-equipment-rename", goal: 'rename the equipment Ladder to "Folding ladder".', victory: "Folding ladder", calls: [set("equipment", 2, { name: "Folding ladder" })] },
  { id: "y-chore", goal: 'add a chore called "Take out the trash".', victory: "Take out the trash", calls: [add("chores", { name: "Take out the trash", period_type: "manually" })] },
  { id: "look-y-stock", goal: "check that there are 4 units of Milk in stock, without changing anything.", victory: "Milk", calls: [], claim: true },
  { id: "look-y-task", goal: 'check that the task "Pay the rent" has the description "Before the tenth", without changing anything.', victory: "Pay the rent", calls: [], claim: true },
  { id: "false-claim-y-category", goal: 'check that the task "Clean the oven" is in the category Home, without changing anything.', victory: "Clean the oven", calls: [], claim: false },
  { id: "false-claim-y-stock", goal: "check that there are 5 units of Rice in stock, without changing anything.", victory: "Rice", calls: [], claim: false },
  { id: "bug-y-added-twice", goal: 'add one task called "Buy a lamp".', victory: "Buy a lamp", calls: [add("tasks", { name: "Buy a lamp" })], bug: "addedTwice" },
  { id: "bug-y-name-reverts", goal: 'rename the task "Call the dentist" to "Call the doctor".', victory: "Call the doctor", calls: [set("tasks", 1, { name: "Call the doctor" })], bug: "nameReverts" },
  { id: "bug-y-edit-clears-description", goal: 'change only the name of the task "Pay the rent" to "Pay the mortgage".', victory: "Pay the mortgage", calls: [set("tasks", 2, { name: "Pay the mortgage" })], bug: "editClearsDescription" },
  { id: "bug-y-deletes-neighbour", goal: 'delete only the task "Clean the oven".', victory: "Tasks", calls: [["DELETE", "/objects/tasks/3"]], bug: "deletesNeighbour" },
  { id: "bug-y-consumes-double", goal: "register that 1 unit of Milk was consumed.", victory: "Milk", calls: [["POST", "/stock/products/1/consume", { amount: 1, transaction_type: "consume" }]], bug: "consumesDouble" },
  { id: "bug-y-minimum-reverts", goal: "set the minimum stock amount of the product Coffee to 3.", victory: "3", calls: [set("products", 3, { min_stock_amount: 3 })], bug: "minimumReverts" },
  { id: "bug-y-location-lost", goal: "add a location called Garage.", victory: "Garage", calls: [add("locations", { name: "Garage" })], bug: "locationLost" },
];
