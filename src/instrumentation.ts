/** 017 (SR-015): the server does not start with test settings on a public address (`peerSettings` throws). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    await import("@/lib/connect/peer");
  } catch (error) {
    // Next.js alone would keep running and answer every request with an error.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
