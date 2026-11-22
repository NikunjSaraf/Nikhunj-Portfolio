/**
 * The contract between the browser, the gateway and the AI service.
 *
 * This package exists so a response shape cannot drift between the three.
 * If the gateway changes a field, the web app fails to compile — which is the
 * entire point. Nothing here has a runtime dependency; it is types plus a few
 * constants that both sides must agree on.
 */

export * from './chat.js';
export * from './content.js';
