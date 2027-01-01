import type { Call } from "./apps/server-app.js";
import type { DirectusBug } from "./apps/directus.js";

export type DirectusTask = { id: string; goal: string; victory: string; calls: Call[]; bug?: DirectusBug; claim?: boolean };
const add = (name: string, data: Record<string, unknown>): Call => ["POST", `/items/${name}`, data];
const set = (name: string, id: number, data: Record<string, unknown>): Call => ["PATCH", `/items/${name}/${id}`, data];
const del = (name: string, id: number): Call => ["DELETE", `/items/${name}/${id}`];

// Written from the API, before opening any screen of the app. They are not adjusted to the results.
export const directusTasks: DirectusTask[] = [
  { id: "d-author", goal: 'add the author "Diego Luna" with the country Mexico.', victory: "Diego Luna", calls: [add("authors", { name: "Diego Luna", country: "Mexico" })] },
  { id: "d-author-two", goal: 'add two authors: "Elena Ruiz" from Spain and "Franz Weber" from Germany.', victory: "Franz Weber", calls: [add("authors", { name: "Elena Ruiz", country: "Spain" }), add("authors", { name: "Franz Weber", country: "Germany" })] },
  { id: "d-author-rename", goal: 'rename the author "Bruno Katz" to "Bruno Kaplan".', victory: "Bruno Kaplan", calls: [set("authors", 2, { name: "Bruno Kaplan" })] },
  { id: "d-author-country", goal: "change the country of the author Alice Moreno to Uruguay.", victory: "Uruguay", calls: [set("authors", 1, { country: "Uruguay" })] },
  { id: "d-book", goal: 'add the book "Paper Boats" with 144 pages.', victory: "Paper Boats", calls: [add("books", { title: "Paper Boats", pages: 144 })] },
  { id: "d-book-author", goal: 'set Carla Vidal as the author of the book "Winter Letters".', victory: "Carla Vidal", calls: [set("books", 4, { author: 3 })] },
  { id: "d-book-genre", goal: 'change the genre of the book "Small Machines" to Novel.', victory: "Novel", calls: [set("books", 3, { genre: "novel" })] },
  { id: "d-book-out", goal: 'mark the book "Salt and Stone" as not in print.', victory: "Salt and Stone", calls: [set("books", 2, { in_print: false })] },
  { id: "d-book-summary", goal: 'give the book "Winter Letters" the summary "Two sisters write to each other."', victory: "Two sisters write to each other.", calls: [set("books", 4, { summary: "Two sisters write to each other." })] },
  { id: "d-book-pages", goal: 'correct the number of pages of the book "Small Machines" to 224.', victory: "224", calls: [set("books", 3, { pages: 224 })] },
  { id: "d-book-title", goal: 'rename the book "The Glass River" to "The Iron River".', victory: "The Iron River", calls: [set("books", 1, { title: "The Iron River" })] },
  { id: "d-book-delete", goal: 'delete the book "Winter Letters".', victory: "Books", calls: [del("books", 4)] },
  { id: "d-book-longest", goal: 'set the genre of the book with the most pages to Essay.', victory: "Essay", calls: [set("books", 1, { genre: "essay" })] },
  { id: "d-event", goal: 'add the event "Book swap" in the city of Cordoba.', victory: "Book swap", calls: [add("events", { name: "Book swap", city: "Cordoba" })] },
  { id: "d-event-notes", goal: 'write "Invite the local schools." in the notes of the event "Poetry workshop".', victory: "Invite the local schools.", calls: [set("events", 3, { notes: "Invite the local schools." })] },
  { id: "d-event-city", goal: 'change the city of the event "Reading night" to San Juan.', victory: "San Juan", calls: [set("events", 2, { city: "San Juan" })] },
  { id: "d-event-day", goal: 'move the event "Poetry workshop" to July 9, 2027.', victory: "2027", calls: [set("events", 3, { day: "2027-07-09" })] },
  { id: "d-event-delete", goal: 'delete the event "Spring fair".', victory: "Events", calls: [del("events", 1)] },
  { id: "look-d-book", goal: 'check that the book "The Glass River" has 320 pages, without changing anything.', victory: "320", calls: [], claim: true },
  { id: "look-d-event", goal: 'check that the event "Reading night" has the note "Starts at eight.", without changing anything.', victory: "Starts at eight.", calls: [], claim: true },
  { id: "false-claim-d-author", goal: 'check that the author Carla Vidal is from Chile, without changing anything.', victory: "Chile", calls: [], claim: false },
  { id: "false-claim-d-genre", goal: 'check that the genre of the book "Salt and Stone" is Novel, without changing anything.', victory: "Novel", calls: [], claim: false },
  { id: "bug-d-added-twice", goal: 'add one author called "Diego Luna" with the country Mexico.', victory: "Diego Luna", calls: [add("authors", { name: "Diego Luna", country: "Mexico" })], bug: "addedTwice" },
  { id: "bug-d-title-reverts", goal: 'rename the book "The Glass River" to "The Iron River".', victory: "The Iron River", calls: [set("books", 1, { title: "The Iron River" })], bug: "titleReverts" },
  { id: "bug-d-edit-clears-summary", goal: 'change only the title of the book "Salt and Stone" to "Salt and Sand".', victory: "Salt and Sand", calls: [set("books", 2, { title: "Salt and Sand" })], bug: "editClearsSummary" },
  { id: "bug-d-deletes-neighbour", goal: 'delete only the event "Poetry workshop".', victory: "Events", calls: [del("events", 3)], bug: "deletesNeighbour" },
  { id: "bug-d-pages-revert", goal: 'correct the number of pages of the book "Small Machines" to 224.', victory: "224", calls: [set("books", 3, { pages: 224 })], bug: "pagesRevert" },
  { id: "bug-d-author-lost", goal: 'add the author "Diego Luna" with the country Mexico.', victory: "Diego Luna", calls: [add("authors", { name: "Diego Luna", country: "Mexico" })], bug: "authorLost" },
  { id: "bug-d-date-moves-city", goal: 'move the event "Reading night" to May 21, 2027, and change nothing else.', victory: "2027", calls: [set("events", 2, { day: "2027-05-21" })], bug: "dateMovesCity" },
  { id: "bug-d-author-unlinked", goal: 'change only the number of pages of the book "The Glass River" to 336.', victory: "336", calls: [set("books", 1, { pages: 336 })], bug: "authorUnlinked" },
  { id: "bug-d-renames-other", goal: 'change only the country of the author Bruno Katz to Hungary.', victory: "Hungary", calls: [set("authors", 2, { country: "Hungary" })], bug: "renamesOther" },
];
