import { api } from "@/lib/api/routes";

// Outside the proxy (its matcher skips api/v1/): `api` checks the key, the limit and the size of the body itself.
const handle = (request: Request) => api.handle(request);
export { handle as GET, handle as PATCH, handle as POST };
