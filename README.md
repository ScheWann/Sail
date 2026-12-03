# Sail

<div align="center">
  <img src="Images/Sail_with_text_white_background.png" height="360" alt="Sail logo"/>
  <br/><br/>
  <p><b>Multi-Omics Resolution-Aware Integration with Reconstructed 3D Chromatin Structures</b></p>
  <p>
    <a href="https://github.com/ScheWann/Sail_General">General Glyph Repo</a> ·
    <a href="https://arcade.evl.uic.edu/sail">Website</a> ·
    <a href="#citation">Paper</a>
  </p>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"/>
  <img alt="Docker" src="https://img.shields.io/badge/run%20with-Docker-2496ED.svg"/>
</div>


## Overview

Chromatin folds into 3D structures that shape gene regulation, yet multi-omics signals (e.g., histone marks, accessibility, expression) are measured along a 1D genome at different resolutions. **Sail** is an interactive visual analytics system that brings these signals into reconstructed 3D chromatin space, so researchers can see where signals co-occur, how they vary across samples, and how they relate to spatial structure.

Sail coordinates 3D chromosome views, genomic annotation tracks, formula-driven scoring, and sample-level comparison in a single workflow.


## Key Features

- **Multi-omics integration in 3D** – map genomic tracks directly onto reconstructed chromatin structures.
- **Resolution-aware signal alignment** – aggregate and align signals measured at different genomic resolutions.
- **Compositional signal analysis** – combine tracks with user-defined formulas to score regions of interest.
- **Coordinated interactive views** – linked 3D, track, and comparison views with brushing and selection.
- **Enhanced spatial pattern encoding** – glyph-based encoding to reveal spatial patterns along the chromatin fiber.

## Getting Started

### Development

```bash
git clone https://github.com/ScheWann/Sail.git
cd Sail
docker compose up --build
```

### Production-like Build

```bash
docker compose -f docker-compose.prod.yml up --build
```

## Reusing the Glyph

The glyph encoding is available as a standalone implementation in [Sail General](https://github.com/ScheWann/Sail_General), so it can be applied to other 3D curvilinear data.


## License

This project is released under the [MIT License](LICENSE).
