/**
 * La IA del usuario no respondió (sin conexión, sin saldo, tiempo agotado).
 *
 * El runner no llama a ningún LLM, pero necesita distinguir esta falla de una
 * respuesta vacía: con una respuesta vacía el run puede seguir; con esta falla
 * no hay quien decida, así que corta con `inconclusive-environment`.
 * `message` se muestra al usuario: quien la lanza no debe incluir datos sensibles.
 */
export class AiProviderError extends Error {
  override readonly name = "AiProviderError";
}
