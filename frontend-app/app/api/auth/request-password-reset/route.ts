import { after } from "next/server";
import { createPasswordResetRequestHandler } from "./handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = createPasswordResetRequestHandler(after);
