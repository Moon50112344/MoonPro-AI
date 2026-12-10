import argparse
import json
import os
import sys
import torch
from diffusers import DPMSolverMultistepScheduler, StableDiffusionPipeline


def main():
    parser = argparse.ArgumentParser(description="MoonPro Local Image Generation Worker")
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--negative-prompt", default="")
    parser.add_argument("--output", required=True)
    parser.add_argument("--width", type=int, default=384)
    parser.add_argument("--height", type=int, default=384)
    parser.add_argument("--steps", type=int, default=6)
    parser.add_argument("--cfg-scale", type=float, default=7.0)
    parser.add_argument("--seed", type=int, default=-1)
    args = parser.parse_args()

    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

    cpu_count = os.cpu_count() or 4
    torch.set_num_threads(min(4, cpu_count))

    print(json.dumps({"event": "progress", "percent": 15, "message": "Loading local diffusion pipeline..."}), flush=True)

    pipe = StableDiffusionPipeline.from_pretrained(
        args.model_dir,
        torch_dtype=torch.float32,
        safety_checker=None,
        requires_safety_checker=False,
        local_files_only=True,
    )
    pipe.scheduler = DPMSolverMultistepScheduler.from_config(pipe.scheduler.config)
    pipe.set_progress_bar_config(disable=True)
    pipe = pipe.to("cpu")
    try:
        pipe.enable_attention_slicing()
    except Exception:
        pass

    generator = None
    if args.seed is not None and args.seed >= 0:
        generator = torch.Generator(device="cpu").manual_seed(int(args.seed))

    total_steps = max(4, min(35, args.steps))

    def step_callback(_pipe, step_idx, _timestep, callback_kwargs):
        pct = 20 + int(((step_idx + 1) / total_steps) * 70)
        print(
            json.dumps({
                "event": "progress",
                "percent": min(92, pct),
                "message": f"Denoising step {step_idx + 1}/{total_steps}..."
            }),
            flush=True,
        )
        return callback_kwargs

    width = max(256, min(768, (args.width // 8) * 8))
    height = max(256, min(768, (args.height // 8) * 8))

    print(json.dumps({"event": "progress", "percent": 20, "message": "Generating image..."}), flush=True)

    result = pipe(
        prompt=args.prompt,
        negative_prompt=args.negative_prompt or None,
        width=width,
        height=height,
        num_inference_steps=total_steps,
        guidance_scale=float(args.cfg_scale),
        generator=generator,
        callback_on_step_end=step_callback,
    )

    image = result.images[0]
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    image.save(args.output, format="PNG")

    print(
        json.dumps({
            "event": "done",
            "percent": 100,
            "output": args.output,
            "width": image.width,
            "height": image.height,
        }),
        flush=True,
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"event": "error", "error": str(exc)}), file=sys.stderr, flush=True)
        sys.exit(1)
