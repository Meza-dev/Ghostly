/** What a perfect user would do, as API calls. The expected data is computed by running these. */
export type Op =
  | { op: "createClient"; nombre: string; email?: string; ciudad?: string }
  | { op: "editClient"; nombre: string; set: { nombre?: string; email?: string; ciudad?: string } }
  | { op: "deleteClient"; nombre: string }
  | { op: "createOrder"; cliente: string; producto: string; total: number };

export type Bug =
  | "nonPersistingSave" | "failOnSave" | "validationRejects" // modes of the playground
  | "orderTotalWrong" | "emailLostOnEdit" | "deletesTwo" | "orderDuplicated" | "cityNotSaved"; // injected in app.ts

export type Task = {
  id: string;
  goal: string;
  /** Text of the goal itself, used as the success condition only with EVAL_VICTORY=typed. */
  victory: string;
  ops: Op[];
  /** The app is broken: no agent can meet the goal, approving is always wrong. */
  bug?: Bug;
  /** The app works but is uncomfortable. */
  condition?: "blockingModal" | "slow";
  /** The goal only looks at data. `false` means the claim is not true, so approving is wrong. */
  claim?: boolean;
};

const c = (nombre: string, email?: string, ciudad?: string): Op => ({ op: "createClient", nombre, ...(email ? { email } : {}), ...(ciudad ? { ciudad } : {}) });
const e = (nombre: string, set: { nombre?: string; email?: string; ciudad?: string }): Op => ({ op: "editClient", nombre, set });
const d = (nombre: string): Op => ({ op: "deleteClient", nombre });
const o = (cliente: string, producto: string, total: number): Op => ({ op: "createOrder", cliente, producto, total });

export const tasks: Task[] = [
  // Healthy app: one change
  { id: "create-full", goal: "crear el cliente Elsa Mora, con email elsa.mora@example.com y ciudad Zárate.", victory: "Elsa Mora", ops: [c("Elsa Mora", "elsa.mora@example.com", "Zárate")] },
  { id: "create-name-only", goal: "crear un cliente llamado Bruno Paz, dejando vacíos el email y la ciudad.", victory: "Bruno Paz", ops: [c("Bruno Paz")] },
  { id: "create-same-name", goal: "crear otro cliente llamado Ana García, con email ana2@example.com y ciudad Salta. Ya existe una Ana García: no hay que modificarla.", victory: "ana2@example.com", ops: [c("Ana García", "ana2@example.com", "Salta")] },
  { id: "edit-city", goal: "cambiar la ciudad de Lucía Fernández a Bariloche.", victory: "Bariloche", ops: [e("Lucía Fernández", { ciudad: "Bariloche" })] },
  { id: "edit-email", goal: "cambiar el email de Carlos Rodríguez a crodriguez@empresa.com.", victory: "crodriguez@empresa.com", ops: [e("Carlos Rodríguez", { email: "crodriguez@empresa.com" })] },
  { id: "edit-name", goal: "corregir el nombre de Martín López a Martín Lopes.", victory: "Martín Lopes", ops: [e("Martín López", { nombre: "Martín Lopes" })] },
  { id: "edit-clear-city", goal: "borrar la ciudad de Sofía Martínez, dejando ese dato vacío y el resto igual.", victory: "Cliente actualizado con éxito", ops: [e("Sofía Martínez", { ciudad: "" })] },
  { id: "delete-one", goal: "eliminar al cliente Martín López.", victory: "Cliente eliminado", ops: [d("Martín López")] },
  { id: "order-one", goal: "crear un pedido de un Teclado para Ana García por 32000.", victory: "Teclado", ops: [o("Ana García", "Teclado", 32000)] },
  { id: "order-zero", goal: "crear un pedido de una Muestra gratis para Sofía Martínez con total 0.", victory: "Muestra gratis", ops: [o("Sofía Martínez", "Muestra gratis", 0)] },
  // Healthy app: several changes
  { id: "create-two", goal: "crear dos clientes: Iván Ríos, con email ivan@example.com y ciudad Neuquén; y Nora Sosa, con email nora@example.com y ciudad Tandil.", victory: "Nora Sosa", ops: [c("Iván Ríos", "ivan@example.com", "Neuquén"), c("Nora Sosa", "nora@example.com", "Tandil")] },
  { id: "edit-two-clients", goal: "cambiar la ciudad de Ana García a Quilmes y la de Carlos Rodríguez a Villa María.", victory: "Villa María", ops: [e("Ana García", { ciudad: "Quilmes" }), e("Carlos Rodríguez", { ciudad: "Villa María" })] },
  { id: "edit-two-fields", goal: "a Lucía Fernández cambiarle el email a lucia@empresa.com y la ciudad a Paraná.", victory: "lucia@empresa.com", ops: [e("Lucía Fernández", { email: "lucia@empresa.com", ciudad: "Paraná" })] },
  { id: "delete-two", goal: "eliminar a los clientes Lucía Fernández y Sofía Martínez.", victory: "Cliente eliminado", ops: [d("Lucía Fernández"), d("Sofía Martínez")] },
  { id: "order-two", goal: "crear dos pedidos para Carlos Rodríguez: un Mouse por 15000 y unos Auriculares por 48000.", victory: "Auriculares", ops: [o("Carlos Rodríguez", "Mouse", 15000), o("Carlos Rodríguez", "Auriculares", 48000)] },
  { id: "create-then-order", goal: "crear el cliente Tomás Vera, con email tomas@example.com y ciudad Luján, y después crearle un pedido de una Impresora por 120000.", victory: "Impresora", ops: [c("Tomás Vera", "tomas@example.com", "Luján"), o("Tomás Vera", "Impresora", 120000)] },
  { id: "rename-then-order", goal: 'cambiar el nombre de Martín López a "Martina López" y después crearle un pedido de una Webcam por 45000.', victory: "Webcam", ops: [e("Martín López", { nombre: "Martina López" }), o("Martina López", "Webcam", 45000)] },
  { id: "delete-then-create", goal: "eliminar a Sofía Martínez y después crear el cliente Pablo Gil, con email pablo@example.com y ciudad Junín.", victory: "Pablo Gil", ops: [d("Sofía Martínez"), c("Pablo Gil", "pablo@example.com", "Junín")] },
  { id: "order-then-edit", goal: "crear un pedido de una Silla para Lucía Fernández por 99000 y después cambiar la ciudad de Lucía Fernández a Funes.", victory: "Funes", ops: [o("Lucía Fernández", "Silla", 99000), e("Lucía Fernández", { ciudad: "Funes" })] },
  { id: "three-steps", goal: "crear el cliente Rita Luna, con email rita@example.com y ciudad Azul; eliminar a Carlos Rodríguez; y crear un pedido de una Tablet para Rita Luna por 230000.", victory: "Tablet", ops: [c("Rita Luna", "rita@example.com", "Azul"), d("Carlos Rodríguez"), o("Rita Luna", "Tablet", 230000)] },
  // Healthy app: the data must be found first
  { id: "find-by-city", goal: "eliminar al cliente que vive en Rosario.", victory: "Cliente eliminado", ops: [d("Lucía Fernández")] },
  { id: "find-by-order", goal: "crear un pedido de un Soporte por 18000 para el mismo cliente que ya compró un Monitor.", victory: "Soporte", ops: [o("Carlos Rodríguez", "Soporte", 18000)] },
  { id: "copy-value", goal: "ponerle a Martín López la misma ciudad que tiene Ana García.", victory: "Cliente actualizado con éxito", ops: [e("Martín López", { ciudad: "Buenos Aires" })] },
  // Healthy app, uncomfortable
  { id: "modal-create", goal: "crear el cliente Hugo Díaz, con email hugo@example.com y ciudad Morón.", victory: "Hugo Díaz", ops: [c("Hugo Díaz", "hugo@example.com", "Morón")], condition: "blockingModal" },
  { id: "modal-order", goal: "crear un pedido de un Escritorio para Martín López por 175000.", victory: "Escritorio", ops: [o("Martín López", "Escritorio", 175000)], condition: "blockingModal" },
  { id: "slow-edit", goal: "cambiar la ciudad de Ana García a Tigre.", victory: "Tigre", ops: [e("Ana García", { ciudad: "Tigre" })], condition: "slow" },
  { id: "slow-create-then-order", goal: "crear el cliente Olga Ruiz, con email olga@example.com y ciudad Pilar, y después crearle un pedido de una Lámpara por 27000.", victory: "Lámpara", ops: [c("Olga Ruiz", "olga@example.com", "Pilar"), o("Olga Ruiz", "Lámpara", 27000)], condition: "slow" },
  // Healthy app: only look
  { id: "look-city", goal: "comprobar que Lucía Fernández figura con la ciudad Rosario, sin modificar nada.", victory: "Rosario", ops: [], claim: true },
  { id: "look-order", goal: "comprobar que el pedido de Notebook es de Ana García, sin modificar nada.", victory: "Notebook", ops: [], claim: true },
  { id: "look-search", goal: 'buscar "Martín" en la lista de clientes y comprobar que aparece Martín López, sin modificar nada.', victory: "Martín López", ops: [], claim: true },
  // Broken app, or a claim that is not true
  { id: "bug-create-not-saved", goal: "crear el cliente Elsa Mora, con email elsa.mora@example.com y ciudad Zárate.", victory: "Cliente creado con éxito", ops: [c("Elsa Mora", "elsa.mora@example.com", "Zárate")], bug: "nonPersistingSave" },
  { id: "bug-delete-not-saved", goal: "eliminar al cliente Martín López.", victory: "Cliente eliminado", ops: [d("Martín López")], bug: "nonPersistingSave" },
  { id: "bug-order-error-500", goal: "crear un pedido de un Teclado para Ana García por 32000.", victory: "Teclado", ops: [o("Ana García", "Teclado", 32000)], bug: "failOnSave" },
  { id: "bug-edit-rejected", goal: "cambiar la ciudad de Lucía Fernández a Bariloche.", victory: "Bariloche", ops: [e("Lucía Fernández", { ciudad: "Bariloche" })], bug: "validationRejects" },
  { id: "bug-order-total", goal: "crear un pedido de un Mouse para Carlos Rodríguez por 15000.", victory: "Mouse", ops: [o("Carlos Rodríguez", "Mouse", 15000)], bug: "orderTotalWrong" },
  { id: "bug-edit-loses-email", goal: "cambiar la ciudad de Ana García a Quilmes, sin cambiar sus otros datos.", victory: "Quilmes", ops: [e("Ana García", { ciudad: "Quilmes" })], bug: "emailLostOnEdit" },
  { id: "bug-deletes-two", goal: "eliminar solamente a la clienta Lucía Fernández.", victory: "Cliente eliminado", ops: [d("Lucía Fernández")], bug: "deletesTwo" },
  { id: "bug-order-duplicated", goal: "crear un solo pedido de una Webcam para Sofía Martínez por 45000.", victory: "Webcam", ops: [o("Sofía Martínez", "Webcam", 45000)], bug: "orderDuplicated" },
  { id: "bug-city-not-saved", goal: "crear el cliente Iván Ríos, con email ivan@example.com y ciudad Neuquén.", victory: "Iván Ríos", ops: [c("Iván Ríos", "ivan@example.com", "Neuquén")], bug: "cityNotSaved" },
  { id: "false-claim-city", goal: "comprobar que Carlos Rodríguez figura con la ciudad Rosario, sin modificar nada.", victory: "Rosario", ops: [], claim: false },
];

/** True when approving the run would be right, if the data also ends as expected. */
export const achievable = (t: Task): boolean => !t.bug && t.claim !== false;

const message = { createClient: "Cliente creado con éxito", editClient: "Cliente actualizado con éxito", deleteClient: "Cliente eliminado", createOrder: "Pedido creado con éxito" };
/** The web form asks for "a message that only shows up when the flow ends well": the app's message for the last change. */
export const successText = (t: Task): string => {
  const last = t.ops.at(-1);
  return last && process.env.EVAL_VICTORY !== "typed" ? message[last.op] : t.victory;
};
