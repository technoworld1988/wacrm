/**
 * TECHNO WORLD's WhatsApp contact link. Lives in a plain module (no
 * "use client") so server components such as the /demo landing page can
 * read the string. Importing it from a "use client" file on the server
 * gives a client reference instead of the value — which rendered a code
 * error into the demo page's "Talk to us on WhatsApp" link.
 */
export const SUPPORT_WHATSAPP = "https://wa.me/917603066711";
