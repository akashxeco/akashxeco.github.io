# Akash Gupta — Interactive Mechanical Engineering Environment

Single-viewport interactive mechanical engineering CAD laboratory featuring **Project Fury V8** (FreeCAD `RC1` frozen / `RC2` branch reconstruction).

- **Real CAD Geometry:** `fury-v8-kinematic.glb` (`64` named parts, `103,788` triangles) and `piston.stl`
- **GPU Multi-Plane Sectioning:** Independent `X`, `Y`, `Z`, and rotated cutting planes with optional stencil-buffered hatched caps
- **720° Coupled Kinematics:** Finite-rod slider-crank (`r = 47.65 mm`, `L = 155.60 mm`), `0.5×` camshaft, `16` OHV valves, `4` turbo wheels, frame stepping, and 8-cylinder 4-stroke phase strip
- **Real CalculiX FEA 3D:** 6 exterior surface stress/displacement meshes exported directly from `.frd` solver outputs
- **Honest Engineering Limitations:** RC1 `81.43 mm³` TDC interference (RC2 relieved), Al 7075-T6 `p99 SF = 0.80` failure, 3D CFD not executed, submodel-only block/head FEA

Akash Gupta · 2027
