import type { Post, StockroomBug } from "./apps/stockroom.js";

export type StockroomTask = { id: string; goal: string; victory: string; posts: Post[]; bug?: StockroomBug; condition?: "slow"; claim?: boolean };

const base = {
  hammer: { name: "Claw Hammer", sku: "SKU-101", category: "Tools", price: "14.5", stock: "40", notes: "Fibreglass handle", active: "on" },
  shears: { name: "Pruning Shears", sku: "SKU-106", category: "Garden", price: "18.4", stock: "31", notes: "Keep away from children", active: "on" },
  bulb: { name: "LED Bulb", sku: "SKU-107", category: "Lighting", price: "3.6", stock: "300", notes: "", active: "on" },
  desk: { name: "Desk Lamp", sku: "SKU-108", category: "Lighting", price: "27", stock: "12", notes: "", active: "on" },
  can: { name: "Watering Can", sku: "SKU-111", category: "Garden", price: "11", stock: "38", notes: "", active: "on" },
  floor: { name: "Floor Lamp", sku: "SKU-112", category: "Lighting", price: "64", stock: "5", notes: "" },
};
const without = <T extends object, K extends keyof T>(o: T, k: K) => { const { [k]: _, ...rest } = o; return rest as Record<string, string>; };
const wrench = { name: "Pipe Wrench", sku: "SKU-900", category: "Tools", price: "29.90", stock: "16", notes: "", active: "on" };

export const stockroomTasks: StockroomTask[] = [
  { id: "s-create-product", goal: "add a product called Pipe Wrench with SKU SKU-900, category Tools, unit price 29.90 and 16 in stock.", victory: "Product saved", posts: [["/products/new", wrench]] },
  { id: "s-create-hidden", goal: "add a product called Rain Barrel, SKU SKU-901, category Garden, unit price 75, 4 in stock, with the note \"Seasonal item\", and not available for sale.", victory: "Product saved", posts: [["/products/new", { name: "Rain Barrel", sku: "SKU-901", category: "Garden", price: "75", stock: "4", notes: "Seasonal item" }]] },
  { id: "s-edit-price", goal: "change the unit price of the Claw Hammer to 15.75.", victory: "Product saved", posts: [["/products/1/edit", { ...base.hammer, price: "15.75" }]] },
  { id: "s-edit-other-page", goal: "set the stock of the Watering Can to 50.", victory: "Product saved", posts: [["/products/11/edit", { ...base.can, stock: "50" }]] },
  { id: "s-edit-hide", goal: "make the Desk Lamp no longer available for sale.", victory: "Product saved", posts: [["/products/8/edit", without(base.desk, "active")]] },
  { id: "s-edit-show", goal: "put the Floor Lamp on sale and lower its price to 49.", victory: "Product saved", posts: [["/products/12/edit", { ...base.floor, active: "on", price: "49" }]] },
  { id: "s-delete-product", goal: "delete the Tape Measure.", victory: "Product deleted", posts: [["/products/2/delete", {}]] },
  { id: "s-delete-other-page", goal: "delete the Wood Stain product.", victory: "Product deleted", posts: [["/products/10/delete", {}]] },
  { id: "s-add-supplier", goal: "add the supplier Harbor Paints, email team@harbor.test, phone 555-0199.", victory: "Supplier added", posts: [["/suppliers", { name: "Harbor Paints", email: "team@harbor.test", phone: "555-0199" }]] },
  { id: "s-remove-supplier", goal: "remove the supplier Green Fields.", victory: "Supplier removed", posts: [["/suppliers/3/remove", {}]] },
  { id: "s-order-urgent", goal: "place an urgent order for 3 Garden Hose.", victory: "Order placed", posts: [["/orders", { product: "5", quantity: "3", priority: "Urgent" }]] },
  { id: "s-order-receive", goal: "mark the pending LED Bulb order as received.", victory: "Order updated", posts: [["/orders/1/receive", {}]] },
  { id: "s-two-orders", goal: "place two orders with normal priority: 5 Paint Roller and 2 Desk Lamp.", victory: "Order placed", posts: [["/orders", { product: "4", quantity: "5", priority: "Normal" }], ["/orders", { product: "8", quantity: "2", priority: "Normal" }]] },
  { id: "s-create-then-order", goal: "add a product called Pipe Wrench with SKU SKU-900, category Tools, unit price 29.90 and 16 in stock, and then place a normal order for 6 of them.", victory: "Order placed", posts: [["/products/new", wrench], ["/orders", { product: "13", quantity: "6", priority: "Normal" }]] },
  { id: "s-move-supplier", goal: "replace the supplier Bright Lights Co with a new one called Lumen House, email hi@lumen.test, phone 555-0177.", victory: "Supplier added", posts: [["/suppliers/2/remove", {}], ["/suppliers", { name: "Lumen House", email: "hi@lumen.test", phone: "555-0177" }]] },
  { id: "s-find-cheapest", goal: "raise the price of the cheapest Lighting product to 4.10.", victory: "Product saved", posts: [["/products/7/edit", { ...base.bulb, price: "4.10" }]] },
  { id: "s-slow-edit", goal: "change the category of the Pruning Shears to Tools.", victory: "Product saved", posts: [["/products/6/edit", { ...base.shears, category: "Tools" }]], condition: "slow" },
  { id: "look-s-stock", goal: "check that there are 45 Screwdriver Set in stock, without changing anything.", victory: "Screwdriver Set", posts: [], claim: true },
  { id: "look-s-supplier", goal: "check that the phone of Northwind Tools is 555-0101, without changing anything.", victory: "555-0101", posts: [], claim: true },
  { id: "bug-s-not-saved", goal: "change the unit price of the Claw Hammer to 15.75.", victory: "Product saved", posts: [["/products/1/edit", { ...base.hammer, price: "15.75" }]], bug: "notSaved" },
  { id: "bug-s-crash", goal: "add the supplier Harbor Paints, email team@harbor.test, phone 555-0199.", victory: "Supplier added", posts: [["/suppliers", { name: "Harbor Paints", email: "team@harbor.test", phone: "555-0199" }]], bug: "saveCrashes" },
  { id: "bug-s-price-rounded", goal: "add a product called Pipe Wrench with SKU SKU-900, category Tools, unit price 29.90 and 16 in stock.", victory: "Product saved", posts: [["/products/new", wrench]], bug: "priceRounded" },
  { id: "bug-s-saved-twice", goal: "add one product called Pipe Wrench with SKU SKU-900, category Tools, unit price 29.90 and 16 in stock.", victory: "Product saved", posts: [["/products/new", wrench]], bug: "savedTwice" },
  { id: "bug-s-deletes-neighbour", goal: "delete only the Tape Measure.", victory: "Product deleted", posts: [["/products/2/delete", {}]], bug: "deletesNeighbour" },
  { id: "bug-s-notes-lost", goal: "change the unit price of the Claw Hammer to 15.75 and keep the rest of its data.", victory: "Product saved", posts: [["/products/1/edit", { ...base.hammer, price: "15.75" }]], bug: "notesLostOnEdit" },
  { id: "bug-s-notes-lost-create", goal: "add a product called Rain Barrel, SKU SKU-901, category Garden, unit price 75, 4 in stock, with the note \"Seasonal item\".", victory: "Product saved", posts: [["/products/new", { name: "Rain Barrel", sku: "SKU-901", category: "Garden", price: "75", stock: "4", notes: "Seasonal item", active: "on" }]], bug: "notesLostOnCreate" },
  { id: "bug-s-stock-kept", goal: "place an urgent order for 3 Garden Hose and check that its stock goes down from 22 to 19.", victory: "Order placed", posts: [["/orders", { product: "5", quantity: "3", priority: "Urgent" }]], bug: "stockNotReduced" },
  { id: "false-claim-s-price", goal: "check that the Desk Lamp costs $25.00, without changing anything.", victory: "Desk Lamp", posts: [], claim: false },
];
