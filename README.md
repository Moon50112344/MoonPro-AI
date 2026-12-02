# MoonPro — Complete Self-Hosted AI Platform

**Power by Moon Studio**

MoonPro is an independent, self-hosted multimodal AI platform developed and owned by Moon Studio. It runs entirely on infrastructure you control, using local open-weight models (`llama.cpp` GGUF or private local `Ollama`), SQLite persistence, and modular local processing engines—with **zero** external commercial AI API dependencies.

---

## 1. Project Overview

MoonPro provides a unified workspace for:
- Local AI chat with Server-Sent Events (SSE) streaming, stop generation, editing, regeneration, and conversation export.
- Official administrator-managed system prompt loaded from `ai/prompt.txt`.
- Product version governance (`MoonPro` Available, `MoonPro+` Locked, `MoonPro++` Locked).
- File upload & Document Intelligence (PDF, DOCX, XLSX, CSV, JSON, Markdown, and source code).
- Data Analysis & Charting with an isolated Python 3 sandbox.
- Downloadable file generation (TXT, MD, PDF, DOCX, XLSX, CSV, JSON, HTML, CSS, JS, ZIP).
- Isolated Projects & Persistent Memory with local vector retrieval.
- Multi-file Code & Document Workspace with snapshots and non-destructive AI edit proposals.
- Custom AI Assistants with backend-enforced tool permissions.
- Honest Multimodal & Voice adapters (`ffmpeg` video frame extraction, VLM, Whisper, Piper, SD/FLUX, Wan) + SSRF-safe Web Research.
- MoonPro Developer API (`/api/v1/*`) with API keys and rate limiting.

## 2. Architecture

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 (Vite), safe Markdown (`marked` + `DOMPurify` + `highlight.js` + `KaTeX`).
- **Backend**: Node.js (v22+) + Express.js (`server.ts`, `backend/`).
- **Database**: SQLite via `better-sqlite3` in WAL mode with foreign keys (`data/moonpro.db`).
- **Inference**: Private local adapters bound strictly to `127.0.0.1` (`services/text-engine/`, `services/vision-engine/`, etc.).

## 3. Requirements

- **OS**: Debian 12, Ubuntu 24.04, or modern Linux VPS/dedicated server.
- **Runtime**: Node.js `>= 22.0.0`, `npm >= 10`.
- **Optional Local Tools**:
  - `llama.cpp` (`llama-server`) or `ollama` for local LLM inference.
  - `ffmpeg` & `ffprobe` for local video metadata and frame extraction.
  - `python3` for isolated dataset sandbox scripts.
  - `whisper.cpp` and `piper` for local STT/TTS.

## 4. Installation

```bash
chmod +x scripts/*.sh
./scripts/install.sh
```

Or manually:

```bash
npm install
npm run migrate
npm run build
```

## 5. Configuration

Copy `.env.example` to `.env` if needed:

```bash
cp .env.example .env
```

Available environment variables:
- `PORT` (default `3000`)
- `APP_URL` (public base URL)
- `MOONPRO_LLAMACPP_URL` (default `http://127.0.0.1:8080`, restricted to localhost/private network)
- `MOONPRO_OLLAMA_URL` (default `http://127.0.0.1:11434`, restricted to localhost/private network)

## 6. Database Initialization

SQLite migrations run automatically on startup and via:

```bash
npm run migrate
```

## 7. Model Installation

MoonPro does not bundle or commit large model binaries. Download any compatible GGUF model into `ai/models/`:

```bash
./scripts/setup-model.sh <gguf-url> qwen2.5-3b-instruct-q4_k_m.gguf
```

Or pull a model with local Ollama:

```bash
ollama pull qwen2.5:3b
```

## 8. AI Service Configuration

Edit `ai/model-config.json` or manage models via the in-app **Admin Console**.
All model endpoints are validated to remain on localhost or private network addresses.

## 9. CPU-Only Deployment

On CPU-only VPS hosts (no GPU/CUDA/Vulkan):

```bash
llama-server -m ai/models/your-model.gguf --host 127.0.0.1 --port 8080 -t $(nproc) -c 4096
```

## 10. GPU Deployment

If NVIDIA CUDA or Vulkan is present, build `llama.cpp` with `-DGGML_CUDA=ON` and offload layers:

```bash
llama-server -m ai/models/your-model.gguf --host 127.0.0.1 --port 8080 -ngl 99 -c 8192
```

## 11. Running MoonPro

- **Development**: `npm run dev`
- **Production**: `npm run build && npm start`
- **Background service scripts**: `./scripts/start.sh` and `./scripts/stop.sh`
- **Default local URL**: `http://localhost:3000`

On first visit, MoonPro prompts you to create the initial **Moon Studio Administrator** account.

## 12. Nginx Configuration

```nginx
server {
    listen 80;
    server_name moonpro.yourdomain.com;
    client_max_body_size 55M;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

## 13. HTTPS Setup

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d moonpro.yourdomain.com
```

## 14. Updating

```bash
git pull
npm install
npm run migrate
npm run build
./scripts/stop.sh && ./scripts/start.sh
```

## 15. Backups

Back up `data/moonpro.db`, `ai/prompt.txt`, `ai/model-config.json`, and `storage/`:

```bash
sqlite3 data/moonpro.db ".backup 'data/moonpro-backup.db'"
tar -czf moonpro-backup-$(date +%F).tar.gz data/moonpro-backup.db ai/prompt.txt ai/model-config.json storage/
```

## 16. Troubleshooting

- **"No self-hosted text model is currently installed or running"**: Start `llama-server` on `127.0.0.1:8080` or `ollama serve` on `127.0.0.1:11434`.
- **Upload rejected**: Check max file size (50 MB) and permitted file extensions.
- **Health check**: Run `./scripts/healthcheck.sh`.

## 17. Developer API Documentation

Authenticate using `Authorization: Bearer mp_live_<your_key>` (generate keys in **Settings & API**):
- `GET /api/v1/health`
- `GET /api/v1/capabilities`
- `GET /api/v1/models`
- `GET /api/v1/tools`
- `POST /api/v1/chat` (`{ message, modelId?, stream? }`)
- `GET / POST /api/v1/conversations`
- `GET / DELETE /api/v1/conversations/:id`
- `POST /api/v1/files/upload`
- `GET /api/v1/files/:id`
- `GET / POST /api/v1/projects`
- `POST /api/v1/images/generate`
- `POST /api/v1/videos/generate`
- `POST /api/v1/audio/transcribe`
- `POST /api/v1/audio/synthesize`
- `GET /api/v1/jobs/:id`

## 18. Security Recommendations

- Keep inference ports (`8080`, `11434`) firewalled to `127.0.0.1` only.
- Always run MoonPro behind HTTPS in production.
- Never commit `.env`, `data/*.db`, or `ai/models/*.gguf` to Git.
- Rotate Developer API keys periodically and review `Admin Console -> Recent Admin Actions`.
