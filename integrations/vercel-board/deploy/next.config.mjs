export default {
  // Use the same package root inside a checkout and standalone on Vercel.
  turbopack: { root: import.meta.dirname },
  serverExternalPackages: ["@vercel/board"],
};
