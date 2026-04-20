# Sail

<div align="center">
  <br/>
  <img src="Images/Sail_with_text_without_background_cropped.png" height="200"/><br/><br/>
  [<text href="http://localhost:5173">Website</text>] •
  [<text href="#citation">Paper</text>]
</div>


## Overview

**Sail** is an interactive visual analytics system for chromatin structure exploration.  
It combines 3D chromosome visualization, genomic annotation tracks, formula-driven scoring, and sample-level comparison in a coordinated workflow.

**Sail:** Multi-Omics Resolution-Aware Integration with 3D Chromatin Structures
Siyuan Zhao, Nafiul Nipu, Hossein Fathollahian, Lin Du, Min Chen, Saeed Boorboor, G. Elisabeta Marai

**Paper:** *Under review*


## Key Features

- Multi-Omics Integration in 3D Chromatin Space
- Resolution-Aware Signal Alignment
- Compositional Signal Analysis
- Interactive Visual Analytics
-Enhanced Spatial Pattern Encoding


## Quick Start

### Development

Run frontend + backend with hot reload:

```bash
docker compose up --build
```

### Production-like Build

Run with Nginx serving frontend and proxying API:

```bash
docker compose -f docker-compose.prod.yml up --build
```


## License

This project is released under the MIT License.