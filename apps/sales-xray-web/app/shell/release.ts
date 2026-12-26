/**
 * The web build this page runs (the image's AC_RELEASE_ID, next.config.ts):
 * what is kept on the device belongs to the build that wrote it, so an answer
 * in an older shape is never drawn by newer code.
 */
export const RELEASE = process.env.NEXT_PUBLIC_AC_RELEASE_ID || "local";
