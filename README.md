# P01-86F-2618 · Interactive Automotive Engineering Viewer

Responsive browser-based 3D CAD presentation viewer for **Project 01 — High-Performance Forged Aluminum Piston** (`Ø 86.00 mm × 65.00 mm`, modeled in **FreeCAD `26.3.0` / OpenCASCADE `8.0.2`**).

## Architecture

- **CAD authoring**: FreeCAD `26.3.0` + OpenCASCADE `8.0.2` (zero Blender / `bpy` dependency).
- **Web visualization**: Vite + TypeScript + Three.js (`STLLoader`, `OrbitControls`, `RoomEnvironment`, `Raycaster`).
- **Asset privacy**: Native `.FCStd` and `.STEP` engineering files are **not** placed in `public/` or `dist/` and are **not** publicly downloadable by default. Only the watertight binary `public/assets/piston.stl` and sanitized `public/assets/piston-metadata.json` (zero local file paths) are bundled.

## Features

- Smooth orbit rotation, zoom, pan (mouse & touch), reset, fullscreen, and PNG screenshot capture.
- Standard views: **ISO**, **Front**, **Rear**, **Left**, **Right**, **Top**, **Bottom**.
- Real-time **section-plane clipping** (`X` pin axis, `Y` thrust axis, `Z` height) with millimeter slider, flip side, and optional plane guide.
- **Verified dimension callouts** projected live from OpenCASCADE metadata (`Ø 86.00 mm`, `H 65.00 mm`, `CH 36.00 mm`, `Ø 22.00 mm`).
- **Feature zone highlights** (Crown & Bowl, 3 Ring Grooves + 6 oil drains, Cylindrical Skirt, Wrist-Pin Bore & Bosses, Underside Structural Ribs) clearly noted as spatial zones on a single solid STL.
- **Raycaster surface probe**: click anywhere on the piston mesh for exact CAD `(X, Y, Z)` mm coordinates, radial offset, surface normal, and geometric zone.
- **Engineering dashboard** separating verified B-Rep measurements from preliminary design assumptions (`Forged 2618`, conceptual density `2.76 g/cm³`).
- **Collaboration**: shareable URL view state (`?view=...&section=...&feature=...`), WhatsApp message formatter, revision log, and browser-local engineering feedback form with JSON export.

## Local Development

```bash
cd viewer
npm install
npm run dev
```

On Windows PowerShell (if script execution policy blocks `npm.ps1`), use `npm.cmd` instead:

```powershell
cd viewer
npm.cmd install
npm.cmd run dev
```

## Production Build

```powershell
npm.cmd run build
npm.cmd run preview
```

Output directory: `viewer/dist/` (static site ready for Cloudflare Pages).

## Deploy to Cloudflare Pages

### Option A — Cloudflare Dashboard (Git or Direct Upload)
1. Run `npm.cmd run build` to produce `viewer/dist/`.
2. Sign in to Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages**.
3. Choose **Upload assets** (Direct Upload) and upload the contents of `viewer/dist/` (or connect a Git repo with build command `npm run build` and output directory `dist`).
4. Confirm `_headers` and `_redirects` are included at the root of `dist/`.

### Option B — Wrangler CLI
```powershell
npx wrangler pages deploy dist --project-name p01-performance-piston-viewer
```

## Sharing via WhatsApp

1. Deploy `dist/` to Cloudflare Pages to obtain your HTTPS URL (e.g. `https://<project>.pages.dev`).
2. Open the deployed viewer, set the desired camera angle / section cut / feature highlight, and click **Share** (or **Review → Copy WhatsApp Message**).
3. Or manually format a WhatsApp click-to-share link:
   ```text
   https://wa.me/?text=Review%20P01-86F-2618%20(Rev%20A)%203D%20Piston%20Viewer%3A%20https%3A%2F%2F<your-pages-url>
   ```

## Regenerating CAD Web Assets

Run FreeCAD via GemCAD MCP against `Project_01_Performance_Piston.FCStd` to re-export:
- Private exchange file: `cad_private/Project_01_Performance_Piston.step`
- Public web mesh: `viewer/public/assets/piston.stl` (binary STL, mm preserved)
- Sanitized metadata: `viewer/public/assets/piston-metadata.json`

## Known Limitations

- Single STL solid mesh (no separate sub-assembly CAD objects fabricated in browser).
- Comments are stored locally in the reviewer's browser (`localStorage`); no backend database is configured.
- Production tolerances (skirt ovality, cold clearances, circlip grooves, valve reliefs, FEA/thermal validation) remain pending engineering input.
