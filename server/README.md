# MUPU desktop optional API bridge

`site-api/` is an unchanged copy of the original site's `app/api/` handlers and their shared modules. The desktop build replaces only the Cloudflare `env` import with `process.env`, then bundles the handlers and Zod 3 into `dist/api.cjs`.

Run `npm ci` and `npm run build`. Electron's local HTTP server can call `handleApi(req, res, origin)` where `origin` is its exact `http://127.0.0.1:<port>` origin. It returns `false` for paths outside the three API routes. The existing renderer `fetch('/api/...')` contracts remain unchanged.

The Gemini and ElevenLabs routes are optional and require the user's corresponding API keys. The Suno website workflow uses the user's signed-in website account and no Suno API. This bridge does not store keys. It accepts Gemini and ElevenLabs keys from the original request headers or `GEMINI_API_KEY` / `ELEVENLABS_API_KEY` in the process environment, and it rejects cross-origin POST requests.

## Suno website jobs

Call `await configureSuno({dataRoot, runJob})` before listening. `dataRoot` must be an absolute path under Electron `app.getPath('userData')`. The app supplies `runJob(job, update)` to operate the signed-in Suno website; this module never contacts Suno directly.

- `POST /api/suno/jobs`: same-origin multipart form with `reference` (WAV File, max 64 MiB), `prompt`, `projectId`, `projectName`. Returns `{id,status}` with HTTP 202.
- `GET /api/suno/jobs/:id`: returns `{id,status,stage?,message?,progress?,candidateCount?}`. Status is `queued`, `running`, `completed`, `failed`, or `unknown`.
- `GET /api/suno/jobs/:id/audio` and `/audio/1`: stream the first and second stored candidate after completion. A recovered historical job can have only one candidate.

The runner receives `{id,workDir,dir,referencePath,promptPath,prompt,projectId,projectName}`. **Before the paid submission click**, it must `await update({attempted:true,stage:'submit'})`. It may later persist a safe receipt with `update({receipt:{taskId,generationId,submittedAt,status}})`. It returns `{candidates:[{path,filename,title?,duration?},...]}` for both website results, or the legacy `{path,filename}` / `{audioPath,filename}` for one result. An `SunoUnknownError` or error with `code='UNKNOWN_SUBMISSION'` records an uncertain outcome. Any error after `attempted:true` is also recorded as `unknown` so it cannot silently retry. A definite error before that boundary records `failed`.

Inputs and status are written under `dataRoot/<job-id>/` before queueing. Only one job runs at a time. On restart, an unattempted queued job resumes; an interrupted running job becomes terminal `unknown`. Identical pending or unknown input returns the existing job ID.

After a person checks the **original** submitted task on Suno and downloads its audio, Electron can call `await reconcileSunoJob({id,audioPath})` from the bundled API. `audioPath` must be an absolute local file path; UNC and device paths are rejected. This function accepts only a persisted `unknown` job with `attempted:true`. It reuses the audio size and format checks, copies the file into that job's data folder, records `reconciledAt`, and changes the job to `completed`. The existing `GET /api/suno/jobs/:id/audio` then returns the restored audio. Invalid files leave the job `unknown`. This is a local programmatic recovery function, not an HTTP route; it never opens Suno or submits a new generation. The person performing recovery must verify that the downloaded audio belongs to the original task.
