/**
 * Demo MSW handlers for Account AI Sources (`/api/v1/ai/sources*`) so the
 * `VITE_DEMO=assist` preview renders live interactive AI sources & routing on
 * Settings → AI instead of hitting the catch-all 404.
 *
 * @module demo/demoAiSourcesHandlers
 */
import { http, HttpResponse } from "msw";

import { createDemoAISourcesStore } from "../uno2/aiSourcesClient";
import type {
  CreateAISourceInput,
  ReportQuotaInput,
  RoutingPolicy,
  UpdateAISourceInput,
} from "../uno2/types";

export function demoAiSourcesHandlers() {
  const store = createDemoAISourcesStore();
  return [
    http.get("*/_account/api/v1/ai/sources", async () =>
      HttpResponse.json(await store.getSnapshot()),
    ),
    http.post("*/_account/api/v1/ai/sources", async ({ request }) => {
      const body = (await request.json()) as CreateAISourceInput;
      return HttpResponse.json(await store.createSource(body), { status: 201 });
    }),
    http.put("*/_account/api/v1/ai/sources/policy", async ({ request }) => {
      const body = (await request.json()) as RoutingPolicy;
      return HttpResponse.json({ policy: await store.updatePolicy(body) });
    }),
    http.patch("*/_account/api/v1/ai/sources/:id", async ({ params, request }) => {
      const body = (await request.json()) as UpdateAISourceInput;
      return HttpResponse.json(await store.updateSource(String(params.id), body));
    }),
    http.delete("*/_account/api/v1/ai/sources/:id", async ({ params }) => {
      await store.deleteSource(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/_account/api/v1/ai/sources/:id/report-quota", async ({ params, request }) => {
      const body = (await request.json()) as ReportQuotaInput;
      return HttpResponse.json(await store.reportQuota(String(params.id), body));
    }),
  ];
}
