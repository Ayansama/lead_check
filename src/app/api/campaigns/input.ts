import { z } from "zod";

const input = z.object({ name: z.string().trim().min(1) });

export async function readName(request: Request) {
  const parsed = input.safeParse(await request.json().catch(() => null));
  return parsed.success ? parsed.data.name : null;
}

export const invalidName = () => Response.json({ error: "Provide a nonblank campaign name." }, { status: 400 });
