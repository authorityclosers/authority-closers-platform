import {
  challengeAnswer,
  challengeToken,
  MCP_HOST,
  onMcpHost,
} from "../../openai-apps-challenge";
import { notHere, publicOrigin } from "../../oauth-discovery";

export const dynamic = "force-dynamic";

/** ChatGPT app directory domain verification: the portal's token as plain text. */
export function GET(request: Request) {
  const origin = publicOrigin(request.headers);
  const host = onMcpHost(request.headers)
    ? MCP_HOST
    : origin && new URL(origin).host;
  const token = host
    ? challengeToken(host, process.env.AC_OPENAI_APPS_CHALLENGE)
    : null;
  return token ? challengeAnswer(token) : notHere();
}
