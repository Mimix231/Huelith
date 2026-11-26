# Huelith Cutout Atelier — Full BiRefNet offline model

**Model:** Full BiRefNet FP32 ONNX, **not Lite**. Source weight file: `src-tauri/resources/models/birefnet/model.onnx` (972,666,916 bytes). Source MIT notice: **`src-tauri/resources/models/birefnet/LICENSE`** (current layout). Legacy `LICENSE.txt` remains accepted for older checkouts.

The source checkpoint expects the full weights at `src-tauri/resources/models/birefnet/model.onnx`. Keep the file and its license in that source directory. Desktop and web builds use that same input.

## What the implementation now does

- In `npm run tauri dev`, the Vite middleware streams `/models/birefnet/onnx/model.onnx` **directly** from `src-tauri/resources/models/birefnet/model.onnx`. It does not copy 973 MB to `public/` or transmit the weights over a Tauri command.
- `public/models/birefnet/config.json` and `preprocessor_config.json` are bundled from the official onnx-community/BiRefNet-ONNX model and are available in development and production. They prevent the old **`Unexpected token '<', '<!doctype' is not valid JSON`** error caused by Vite returning the application's `index.html` instead of a missing config.
- ONNX Runtime WASM files are served directly from the installed `onnxruntime-web` package in development; Vite includes their `.wasm` and `.mjs` artifacts in `dist/models/runtime/` when building.
- `npm run build` puts the full model in `dist/models/birefnet/onnx/model.onnx` for ordinary web builds. `npm run desktop:build` uses Vite desktop mode and bundles the full model once as a Tauri resource at `models/birefnet/onnx/model.onnx`. The desktop loader opens the installed model through the asset protocol with a scope restricted to its configuration and weights. The build includes the model MIT notice and separate ONNX Runtime MIT and Transformers.js Apache 2.0 notices. The repository supplies the runtime notices under `third-party-licenses/` when the npm packages omit them.
- The BiRefNet loader has `allowRemoteModels=false`. No internet request is necessary **after installation**. It checks that JSON config is real JSON rather than HTML and reports actionable errors if a model resource is missing.
- **Manual Cutout never depends on BiRefNet**. You can start from the full image and use Clear/Keep brushes, with editable non-destructive masks, undo/redo, feathering and edge adjustment.

## Prepare, verify and release (Windows PowerShell)

```powershell
npm ci
npm run check
npm run verify:birefnet
npm run tauri dev
# Once tested in Windows:
npm run release:with-birefnet
```

The verifier reads the full ONNX model **at its original Tauri-source path**, checks its exact file length and original published SHA-256, checks the license and model configs, and ensures the local ONNX WASM runtime exists. It **does not copy or redownload the model**. You can run `npm run prepare:birefnet` as an alias for this validation.

**Official weights SHA-256:** `58f621f00f5d756097615970a88a791584600dcf7c45b18a0a6267535a1ebd3c`.

**Repository:** https://huggingface.co/onnx-community/BiRefNet-ONNX (conversion from https://huggingface.co/ZhengPeng7/BiRefNet). Model metadata and preprocessing were taken from that project's published configuration: RGB ImageNet normalization, resize to 1024 × 1024. Keep the original license and review third-party dataset/license obligations before redistribution.

## Release test checklist

1. Confirm `/models/birefnet/config.json` loads as `application/json` with `model_type: "birefnet"` (not HTML).
2. Confirm `npm run verify:birefnet` succeeds with your local full model and fails when the model/notice is missing or corrupted.
3. Launch Huelith offline and use **Remove Background · BiRefNet (Full)** on an image. Verify that inference actually completes with WebGPU or the ONNX WASM fallback and returns a valid alpha matte. A large FP32 model can exceed GPU or system RAM limits on some PCs.
4. Independently test **Manual Clear — start with image**, Keep and Clear brushes, the sliders, Undo/Redo, saved masks, and reopening `.huelith` documents.
5. Run a Windows production installer and verify that `models/birefnet/onnx/model.onnx` is present once in the installed application resources. Verify that the full model and its license are accessible to Cutout and test inference without a network connection.

## Verification status in this patch

The Windows build validates the full ONNX weight hash before linking. The desktop resource layout keeps the large file outside the linked executable. Run the installed Cutout test above to qualify inference on a particular machine.
