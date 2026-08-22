import { NextResponse } from "next/server";
import { buildOpenApiDocument } from "@/lib/api-spec";

export const dynamic = "force-dynamic";

/** Public machine-readable spec (no key required): import into Swagger UI,
 *  Postman, or a code generator. Human version at /developers. */
export async function GET() {
  return NextResponse.json(buildOpenApiDocument());
}
