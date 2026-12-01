import { after } from "next/server";
import { createPasswordResetHandler } from "./handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = createPasswordResetHandler(after);
