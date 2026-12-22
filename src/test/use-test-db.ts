import { testUrl } from "./test-db";

process.env.DATABASE_URL = testUrl(process.env.DATABASE_URL!);
