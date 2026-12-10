import { apiErrors } from "@console/db";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { registerAuthRoutes } from "./auth.js";
import { registerWebhookRoutes } from "./webhooks.js";
import { registerReadRoutes } from "./routes/read.js";
import { registerMyWorkRoutes } from "./routes/mywork.js";
import { registerEnvironmentRoutes } from "./routes/environments.js";
import { registerSimRunRoutes } from "./routes/sim-runs.js";
import { registerProjectTestRoutes } from "./routes/project-tests.js";
import { registerFlowRoutes } from "./routes/flow.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerGateRoutes } from "./routes/gate.js";
import { registerTreeRoutes } from "./routes/tree.js";
import { registerWriteRoutes } from "./routes/write.js";
import { registerQaRoutes } from "./routes/qa.js";
import { registerOnboardingRoutes } from "./routes/onboarding.js";
import { registerOrchestratorRoutes } from "./routes/orchestrator.js";
import { registerOpsRoutes } from "./routes/ops.js";
import { registerActivityRoutes } from "./routes/activity.js";
import { registerShapeRoutes } from "./routes/shape.js";
import { registerPlannerRoutes } from "./routes/planner.js";
import { registerEstateRoutes } from "./routes/estates.js";
import { registerSetupRoutes } from "./setup.js";
import { registerTelegramRoutes } from "./telegram/index.js";
import { registerToolRoutes } from "./routes/tools.js";
import { registerModelRoutes } from "./routes/models.js";
import { registerNewRepoRoutes } from "./routes/new-repo.js";
import { registerPersonalTokenRoutes } from "./routes/personal-tokens.js";
import type { AppDeps } from "./context.js";
import { SignInRequiredError } from "./user-token.js";

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: deps.cfg.NODE_ENV === "test" ? "warn" : "info" } });
  await app.register(cookie);

  // No CORS is registered on purpose: the SPA is same-origin behind the edge
  // proxy, and the absence of CORS is one of the two CSRF layers (plan 02 §1a).
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.url.startsWith("/api/")) {
      reply.header("cache-control", "no-store");
      reply.header("x-content-type-options", "nosniff");
    }
    return payload;
  });

  /**
   * A grant the Console could not renew is a 401 with `reauth`, never a 500.
   * Routes that talk to GitHub on the user's behalf are spread across a dozen
   * files; handling it here means a new one cannot forget to, and the SPA gets
   * one machine-readable signal to send the person back through GitHub.
   */
  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof SignInRequiredError) {
      return reply.code(401).send({ error: err.message, reauth: true });
    }
    req.log.error({ err }, "unhandled route error");
    const status = typeof err.statusCode === "number" && err.statusCode >= 400 ? err.statusCode : 500;
    if (status === 500) {
      // Kept in the database because a deploy replaces the container and its
      // log with it; what the operator reads later is this row.
      void deps.dbh.db
        .insert(apiErrors)
        .values({
          method: req.method,
          path: req.url.slice(0, 500),
          status,
          name: err.name ?? null,
          message: String(err.message ?? err).slice(0, 2000),
          stack: typeof err.stack === "string" ? err.stack.slice(0, 4000) : null,
          actor: (req as { ctxLogin?: string }).ctxLogin ?? null,
        })
        .catch((e: unknown) => req.log.warn({ err: e }, "could not record the error"));
    }
    return reply.code(status).send({ error: status === 500 ? "internal error" : err.message });
  });

  app.get("/api/health", async () => ({ ok: true, service: "console-api" }));

  registerSetupRoutes(app, deps);
  registerAuthRoutes(app, deps);
  registerWebhookRoutes(app, deps);
  registerEstateRoutes(app, deps);
  registerReadRoutes(app, deps);
  registerMyWorkRoutes(app, deps);
  registerEnvironmentRoutes(app, deps);
  registerSimRunRoutes(app, deps);
  registerProjectTestRoutes(app, deps);
  registerFlowRoutes(app, deps);
  registerSettingsRoutes(app, deps);
  registerProjectRoutes(app, deps);
  registerGateRoutes(app, deps);
  registerTreeRoutes(app, deps);
  registerWriteRoutes(app, deps);
  registerQaRoutes(app, deps);
  registerOnboardingRoutes(app, deps);
  registerOrchestratorRoutes(app, deps);
  registerOpsRoutes(app, deps);
  registerActivityRoutes(app, deps);
  registerShapeRoutes(app, deps);
  registerPlannerRoutes(app, deps);
  registerTelegramRoutes(app, deps);
  registerToolRoutes(app, deps);
  registerModelRoutes(app, deps);
  registerNewRepoRoutes(app, deps);
  registerPersonalTokenRoutes(app, deps);

  return app;
}
