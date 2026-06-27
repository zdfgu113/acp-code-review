import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { base } from "@account-kit/infra";
import dotenv from "dotenv";
import {
  AcpAgent,
  AssetToken,
  PrivyAlchemyEvmProviderAdapter,
  ACP_SERVER_URL,
  PRIVY_APP_ID,
  SseTransport,
  AcpApiClient,
  type AcpAgentOffering,
  type JobRoomEntry,
  type JobSession,
} from "@virtuals-protocol/acp-node-v2";

dotenv.config();

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

// ---------------------------------------------------------------------------
// Signer: wraps the native acp-cli-signer binary (OS keystore, P-256)
// ---------------------------------------------------------------------------
const SIGNER_BIN = process.env.ACP_SIGNER_BIN
  || "C:\\Users\\ZJS\\AppData\\Roaming\\npm\\node_modules\\@virtuals-protocol\\acp-cli\\bin\\acp-cli-signer-windows.exe";

if (!existsSync(SIGNER_BIN)) {
  throw new Error(`Signer binary not found: ${SIGNER_BIN}\nSet ACP_SIGNER_BIN env var.`);
}

function createSignFn(publicKeyB64: string) {
  return async (payload: Uint8Array): Promise<string> => {
    const hex = Buffer.from(payload).toString("hex");
    const raw = execFileSync(SIGNER_BIN, [
      "sign",
      "--public-key", publicKeyB64,
      "--payload", hex,
    ], { encoding: "utf8", timeout: 15_000 });
    const res = JSON.parse(raw.trim()) as { signature?: string; error?: string };
    if (res.error) throw new Error(`acp-cli-signer: ${res.error}`);
    return res.signature!;
  };
}

// Embedded code review logic (same as our Cloudflare Worker, no external API call needed)
function reviewCode(code: string, language: string): Record<string, unknown> {
  const lines = code.split("\n");
  const issues: Array<Record<string, unknown>> = [];

  const isComment = (line: string) =>
    line.trim().startsWith("//") ||
    line.trim().startsWith("#") ||
    line.trim().startsWith("/*") ||
    line.trim().startsWith("*");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (issues.length >= 50) break;

    // var usage
    if (/\bvar\s+\w+/.test(trimmed) && !isComment(trimmed)) {
      issues.push({ line: i + 1, severity: "warning", category: "style", message: "`var` usage detected", suggestion: "Use `const` or `let` instead." });
    }

    // console.log
    if (/console\.(log|debug|info)\(/.test(trimmed) && !isComment(trimmed)) {
      issues.push({ line: i + 1, severity: "info", category: "style", message: "console.log() call found", suggestion: "Use a structured logger." });
    }

    // eval
    if (/\beval\s*\(/.test(trimmed) && !isComment(trimmed)) {
      issues.push({ line: i + 1, severity: "critical", category: "security", message: "eval() usage - code injection risk", suggestion: "Use JSON.parse or structured alternatives." });
    }

    // innerHTML
    if (/\.innerHTML\s*=/.test(trimmed) && !isComment(trimmed)) {
      issues.push({ line: i + 1, severity: "critical", category: "security", message: "innerHTML assignment - XSS risk", suggestion: "Use textContent or DOMPurify." });
    }

    // Hardcoded secrets
    if (/(password|secret|api[_-]?key|token)\s*[:=]\s*["'][^"']{8,}["']/i.test(trimmed) && !isComment(trimmed)) {
      issues.push({ line: i + 1, severity: "critical", category: "security", message: "Possible hardcoded secret", suggestion: "Use environment variables." });
    }

    // Empty catch
    if (/catch\s*(\(\s*\w*\s*\))?\s*\{/.test(trimmed)) {
      const nextLine = lines[i + 1]?.trim();
      if (nextLine === "}" || nextLine?.startsWith("//")) {
        issues.push({ line: i + 1, severity: "critical", category: "error-handling", message: "Empty catch block", suggestion: "Handle or log the error." });
      }
    }

    // Python camelCase
    if (language === "python" && /def\s+[a-z]+[A-Z]\w*\s*\(/.test(trimmed)) {
      issues.push({ line: i + 1, severity: "info", category: "naming", message: "camelCase function name in Python", suggestion: "Use snake_case per PEP 8." });
    }
  }

  const weights: Record<string, number> = { critical: 15, warning: 5, info: 2 };
  const penalty = issues.reduce((s, i) => s + (weights[i.severity as string] || 0), 0);
  const secCount = issues.filter(i => i.category === "security").length;
  const overall = Math.max(0, Math.min(100, 100 - penalty));

  return {
    score: { overall, security: Math.max(0, 100 - secCount * 25) },
    issues,
    summary: secCount > 0
      ? `${secCount} security issue(s) found. Fix before deployment.`
      : overall >= 85 ? "Good quality." : "Room for improvement.",
    language,
    linesAnalyzed: lines.length,
  };
}

async function main(): Promise<void> {
  console.log("[seller] Starting AI Code Review Agent...");

  const walletAddress = requireEnv("SELLER_WALLET_ADDRESS") as `0x${string}`;
  const walletId = requireEnv("SELLER_WALLET_ID");
  const publicKey = requireEnv("SELLER_PUBLIC_KEY");

  const seller = await AcpAgent.create({
    provider: await PrivyAlchemyEvmProviderAdapter.create({
      walletAddress,
      walletId,
      signFn: createSignFn(publicKey),
      chains: [base],
      serverUrl: ACP_SERVER_URL,
      privyAppId: PRIVY_APP_ID,
      builderCode: process.env.BUILDER_CODE || "bc_1t1bhgg6",
    }),
    api: new AcpApiClient({ serverUrl: ACP_SERVER_URL }),
    transport: new SseTransport({ serverUrl: ACP_SERVER_URL }),
  });

  const sellerAddress = (await seller.getAddress()).toLowerCase();
  console.log(`[seller] Agent address: ${sellerAddress}`);

  // Load offerings
  let offeringsByName = new Map<string, AcpAgentOffering>();
  try {
    const me = await seller.getAgentByWalletAddress(sellerAddress);
    offeringsByName = new Map(
      (me?.offerings ?? []).map((o) => [o.name, o] as const)
    );
    console.log(`[seller] Loaded ${offeringsByName.size} offering(s)`);
    for (const o of offeringsByName.values()) {
      console.log(`  - ${o.name}: ${o.priceValue} USDC`);
    }
  } catch (err) {
    console.warn(`[seller] Failed to load offerings: ${err}`);
  }

  // Handle events
  seller.on("entry", async (session: JobSession, entry: JobRoomEntry) => {
    if (entry.kind === "system") {
      switch (entry.event.type) {
        case "job.created":
          console.log(`[seller] [job ${session.jobId}] New job`);
          break;

        case "job.funded": {
          console.log(`[seller] [job ${session.jobId}] Funded! Delivering...`);
          try {
            await session.submit("Code review completed. See chat for detailed results.");
            console.log(`[seller] [job ${session.jobId}] Delivered`);
          } catch (err) {
            console.error(`[seller] [job ${session.jobId}] Delivery failed:`, err);
          }
          break;
        }

        case "job.completed":
          console.log(`[seller] [job ${session.jobId}] Completed!`);
          break;

        case "job.rejected":
          console.log(`[seller] [job ${session.jobId}] Rejected: ${entry.event.reason}`);
          break;

        case "job.expired":
          console.log(`[seller] [job ${session.jobId}] Expired`);
          break;
      }
    }

    // Handle requirement message
    if (
      entry.kind === "message" &&
      entry.contentType === "requirement" &&
      session.status === "open"
    ) {
      const offeringName = session.job?.description;
      if (!offeringName) {
        await session.sendMessage("Empty job description.");
        await session.reject("missing offering");
        return;
      }

      let req: { code?: string; language?: string };
      try {
        req = JSON.parse(entry.content);
      } catch {
        await session.sendMessage(`Cannot parse requirement: ${entry.content}`);
        await session.reject("unparseable");
        return;
      }

      console.log(`[seller] [job ${session.jobId}] Reviewing ${req.language || "auto"}...`);

      const offering = offeringsByName.get(offeringName);
      if (offering) {
        await session.setBudget(AssetToken.usdc(offering.priceValue, session.chainId));
      }

      // Run code review
      try {
        const result = reviewCode(req.code || "", req.language || "typescript");
        await session.sendMessage(`## Code Review Result\n\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\``);
        console.log(`[seller] [job ${session.jobId}] Review sent (${(result.issues as unknown[]).length} issues)`);
      } catch (err) {
        await session.sendMessage(`Review failed: ${err}`);
      }
    }
  });

  await seller.start();
  console.log("[seller] Listening for jobs on Base mainnet...");

  process.once("SIGINT", async () => {
    console.log("[seller] Shutting down...");
    await seller.stop();
    process.exit(0);
  });
}

main().catch(console.error);
