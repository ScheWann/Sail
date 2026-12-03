import { useEffect, useEffectEvent, useLayoutEffect, useState, useRef, useMemo, useCallback } from "react";
import type { ComponentRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, Html } from "@react-three/drei";
import * as THREE from "three";
import { ConvexGeometry } from "three/examples/jsm/geometries/ConvexGeometry.js";
import { Select, Switch, Button, Tooltip, Popover, Checkbox, message, Modal, Table, Dropdown, Input, Space, Spin, Tag, ConfigProvider, Tree, Slider } from "antd";
import type { InputRef, MenuProps, TableColumnType, TreeDataNode } from "antd";
import { UnorderedListOutlined, FilterOutlined, SearchOutlined, DownOutlined, FileSearchOutlined, CheckOutlined, LoadingOutlined, CloseOutlined, DatabaseOutlined, UploadOutlined, DeleteOutlined, ProfileOutlined, HeatMapOutlined } from "@ant-design/icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import apiClient, { type BinnedTrack, type CombinationStructureAnalysisResponse, type EnhancerBin, type SignificantCombination } from "../api/client";
import { useLoading } from "../contexts/LoadingContext";
import { computeBestView, type Vec3 } from "../utils/bestView";
import { ENCODE_COLUMNS, ENCODE_TABLES, encodeTrackUrl, parseEncodeTable, type EncodeColumn, type EncodeTrack } from "../utils/encode";
import {
    EXAMPLE_DATASETS,
    EXAMPLE_REGULATION_THRESHOLD,
    EXAMPLE_TRACK_NAMES,
    GENE_LIST_PATH,
    exampleDataPaths,
    exampleLabel,
    type DatasetParams,
} from "../utils/exampleData";
import {
    parseBeadPositions,
    parseChromHMMBins,
    parseGenes,
    parseHicCsv,
    parseRankedSamples,
    type Gene,
    type HicContact,
    type RankedSample,
} from "../utils/parsers";
import { deleteUploadSession, getAllUploadSessions, getUploadSession, type UploadSession } from "../utils/uploadIndexedDB";
import UploadModal from "./UploadModal";

interface ChromosomeViewerProps {
    sessionId?: string;
    cellLine: string;
    chrId: string;
    startValue: number;
    endValue: number;
    sampleId: number;
}

interface BeadData {
    position: Vec3;
    trackValues: number[];
}

/** A track binned at the bead resolution: raw for the formula score, normalized for drawing. */
type TrackBins = Pick<BinnedTrack, "raw" | "normalized">;

/** A dataset's tracks, by name. */
interface TrackSet {
    binSize: number;
    tracks: Record<string, TrackBins>;
}

/** Everything a panel loads for one dataset and sample. */
interface DatasetContent {
    positions: Vec3[];
    trackSet: TrackSet;
    hicData: HicContact[] | null;
    chromHMMCsv: string | null;
    distanceMatrix: Blob | null;
    regulationThreshold: number;
}

interface ExampleTracksJson {
    region: { bin_size: number };
    tracks: Record<string, TrackBins>;
}

type ComparisonParams = DatasetParams & { sessionId?: string };

type EncodeAddedTrack = EncodeTrack & { type: "encode"; id: string };

/** A track in the panel: shipped with the dataset ("initial") or imported from ENCODE. */
type AddedTrack = { type: "initial"; id: string; name: string } | EncodeAddedTrack;

type FormulaItem = { key: string; label: string; formula: string; must: string[]; not: string[] };

type FormulaBox = "must" | "not";

type TadRange = { start: number; end: number };

const DEFAULT_RESOLUTION = 5000;

const PRESET_FORMULAS: FormulaItem[] = [
    { key: "active_promoter", label: "Active Promoter", formula: "DNase ∩ H3K4me3 ∩ H3K27ac", must: ["DNase", "H3K4me3", "H3K27ac"], not: [] },
    { key: "active_enhancer", label: "Active Enhancer", formula: "DNase ∩ H3K4me1 ∩ H3K27ac", must: ["DNase", "H3K4me1", "H3K27ac"], not: [] },
    { key: "poised_enhancer", label: "Poised Enhancer", formula: "H3K4me1 \\ H3K27ac", must: ["H3K4me1"], not: ["H3K27ac"] },
];

/** Width of the right control column; the bead-distance heatmap box matches it. */
const VIEWER_RIGHT_PANEL_WIDTH_PX = 250;
/** Canvas strip the right column covers, its 10px edge offset mirrored as a gap before the structure. */
const VIEWER_RIGHT_COLUMN_INSET_PX = VIEWER_RIGHT_PANEL_WIDTH_PX + 2 * 10;
/** Heatmap canvas side, so that its box (1px border + 6px padding per side) is as wide as the column. */
const BEAD_DISTANCE_HEATMAP_SIZE_PX = VIEWER_RIGHT_PANEL_WIDTH_PX - (1 + 6) * 2;
// Width bounds of the sample comparison drawer, as a share of the viewer; the minimum is also the
// default in index.css.
const COMPARISON_MIN_WIDTH_PCT = 30;
const COMPARISON_MAX_WIDTH_PCT = 50;
const MAX_COMPARISON_SAMPLES = 3;
/**
 * r3f debounces its resize observer (50ms, trailing), so a continuous drag of the drawer edge never
 * settles and the scene lurches between pauses. Without the debounce the canvas tracks the drawer.
 */
const COMPARISON_CANVAS_RESIZE = { scroll: true, debounce: { scroll: 0, resize: 0 } };
/** Duration of the main/comparison split animation (the 0.6s flex-basis transition plus slack). */
const LAYOUT_TRANSITION_MS = 620;
const NOOP = () => { };
/** Raycast override that takes a mesh out of pointer picking without detaching its handlers. */
const SKIP_RAYCAST = () => { };
const MESH_RAYCAST = THREE.Mesh.prototype.raycast;
const INSTANCED_MESH_RAYCAST = THREE.InstancedMesh.prototype.raycast;
/** Pointer travel (px) that turns a press into an orbit drag; below it the release is a click. */
const DRAG_THRESHOLD_PX = 4;
// The Filter Combinations popover hangs by its top edge, this far above its button's centre (half its
// fully expanded height), so a growing tree extends it downwards instead of re-centring it.
const K_POPOVER_ANCHOR_PX = 184;
const K_POPOVER_BUTTON_HALF_PX = 12;

const SCENE_BACKGROUND = "#0a1929";
// Radius and colour vary per bead and ride along as instance attributes: one draw call for all beads.
const BEAD_BASE_RADIUS = 3.5;
const BEAD_ENLARGED_RADIUS = BEAD_BASE_RADIUS * 3;
const BEAD_OPAQUE_OPACITY = 0.9;
const BEAD_COLOR_DEFAULT = "#FFFFFF";
const BEAD_COLOR_HIGHLIGHT = "#D8A865"; // selected, hovered or enhancer
const BEAD_COLOR_GENE = "#ff4d6d"; // gene or promoter
const BEAD_COLOR_CHROMHMM = "#0077b6";
/** Radius a track ribbon reaches at full signal, beyond its baseline ring. */
const MAX_RIBBON_RADIUS = 20;
/** Room kept around each bead centre when framing a structure: enlarged beads plus their ribbons. */
const BEST_VIEW_MARGIN = BEAD_ENLARGED_RADIUS + MAX_RIBBON_RADIUS;
/** The epsilon three's OrbitControls uses to decide a camera change is worth reporting. */
const CAMERA_REST_EPS = 0.000001;
/** Frames painted after the camera settles, so the resting pose is shown. */
const CAMERA_REST_FRAMES = 2;
// A new structure fades in while the camera settles from slightly further out; a reset glides from
// wherever the camera is.
const APPEAR_DURATION_MS = 800;
const APPEAR_DOLLY_FACTOR = 1.18;
const RESET_DURATION_MS = 600;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

const TRACK_COLORS = ["#ff6b6b", "#45b7d1", "#4daf4a", "#6c5ce7", "#f3722c", "#f9ca24", "#ff9ff3", "#a29bfe", "#00d2d3", "#54a0ff"];
/** Ribbon colour of a formula score. */
const FORMULA_TRACK_COLOR = "#ff6b6b";
/** A formula score is a single track. */
const FORMULA_TRACK_INDICES = [0];
const RING_COLORS = ["#FF6B9D", "#00FF88", "#FFD700", "#00BFFF", "#FF4500", "#9370DB"];

const BUTTON_TOKENS = {
    defaultBg: "rgba(55, 65, 81, 0.9)",
    defaultBorderColor: "rgba(100, 116, 139, 0.6)",
    defaultColor: "rgba(255, 255, 255, 0.85)",
    defaultHoverBg: "rgba(71, 85, 105, 0.95)",
    defaultHoverBorderColor: "rgba(148, 163, 184, 0.7)",
    defaultHoverColor: "rgba(255, 255, 255, 0.95)",
    defaultActiveBg: "rgba(51, 65, 85, 0.95)",
    defaultActiveBorderColor: "rgba(148, 163, 184, 0.7)",
    defaultActiveColor: "rgba(255, 255, 255, 0.95)",
};
const SELECT_TOKENS = {
    fontSize: 14,
    colorBgContainer: "rgba(55, 65, 81, 0.9)",
    colorBgElevated: "rgba(45, 55, 72, 0.98)",
    colorBorder: "rgba(100, 116, 139, 0.6)",
    colorText: "rgba(255, 255, 255, 0.85)",
    colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
    colorIcon: "rgba(255, 255, 255, 0.45)",
    optionSelectedBg: "rgba(100, 116, 139, 0.4)",
    optionActiveBg: "rgba(100, 116, 139, 0.25)",
    selectorBg: "rgba(55, 65, 81, 0.9)",
};
const MODAL_TOKENS = {
    contentBg: "rgba(30, 41, 59, 0.98)",
    headerBg: "rgba(30, 41, 59, 0.98)",
    titleColor: "rgba(255, 255, 255, 0.9)",
    colorText: "rgba(255, 255, 255, 0.85)",
    colorIcon: "rgba(255, 255, 255, 0.6)",
    colorIconHover: "rgba(255, 255, 255, 0.9)",
};
const BUTTON_THEME = { components: { Button: BUTTON_TOKENS } };
const SELECT_THEME = { components: { Select: SELECT_TOKENS } };
const SAMPLE_SELECT_THEME = {
    components: {
        Select: {
            colorBgContainer: "rgba(55, 65, 81, 0.9)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
            colorText: "rgba(255, 255, 255, 0.85)",
            colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
            colorIcon: "rgba(255, 255, 255, 0.45)",
            optionSelectedBg: "rgba(59, 130, 246, 0.25)",
            optionActiveBg: "rgba(148, 163, 184, 0.2)",
            colorBgElevated: "rgba(30, 41, 59, 0.98)",
        },
    },
};
const CHROMHMM_SELECT_THEME = {
    token: {
        colorBorderDisabled: "rgba(100, 116, 139, 0.35)",
        colorBgContainerDisabled: "rgba(50, 60, 80, 0.6)",
    },
    components: { Select: { ...SELECT_TOKENS, clearBg: "rgba(71, 85, 105, 0.8)" } },
};
const SWITCH_THEME = {
    components: {
        Switch: {
            colorPrimary: "rgba(96, 165, 180, 0.95)",
            colorPrimaryHover: "rgba(110, 180, 195, 0.95)",
            handleBg: "rgba(255, 255, 255, 0.95)",
            colorTextQuaternary: "rgba(71, 85, 105, 0.9)",
            colorTextTertiary: "rgba(71, 85, 105, 0.7)",
            trackPadding: 2,
        },
    },
};
const SLIDER_THEME = {
    components: {
        Slider: {
            trackBg: "rgba(96, 165, 180, 0.6)",
            trackHoverBg: "rgba(96, 165, 180, 0.8)",
            railBg: "rgba(100, 116, 139, 0.4)",
            railHoverBg: "rgba(100, 116, 139, 0.6)",
            handleColor: "rgba(96, 165, 180, 0.9)",
            handleActiveColor: "rgba(96, 165, 180, 1)",
            dotActiveBorderColor: "rgba(96, 165, 180, 0.9)",
        },
    },
};
const ENHANCER_CHECKBOX_THEME = {
    components: {
        Checkbox: {
            colorPrimary: "rgba(100, 116, 139, 0.9)",
            colorPrimaryHover: "rgba(148, 163, 184, 0.9)",
            colorBgContainer: "rgba(55, 65, 81, 0.6)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
        },
    },
};
const COMBINATION_TREE_THEME = {
    token: { colorPrimary: "#64748b" },
    components: {
        Tree: {
            colorBgContainer: "transparent",
            colorText: "rgba(255,255,255,0.85)",
            colorTextDescription: "rgba(255,255,255,0.65)",
            controlItemBgHover: "rgba(100, 116, 139, 0.3)",
            controlItemBgActive: "rgba(100, 116, 139, 0.5)",
            colorPrimary: "#64748b",
            colorPrimaryHover: "#94a3b8",
        },
        Checkbox: {
            colorPrimary: "#64748b",
            colorPrimaryHover: "#94a3b8",
            colorBgContainer: "rgba(55, 65, 81, 0.6)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
        },
    },
};
const ADD_FORMULA_MODAL_THEME = {
    components: {
        Modal: MODAL_TOKENS,
        Button: {
            ...BUTTON_TOKENS,
            colorPrimary: "rgba(96, 165, 180, 0.95)",
            colorPrimaryHover: "rgba(110, 180, 195, 0.95)",
            primaryColor: "rgba(30, 41, 59, 0.95)",
        },
        Input: {
            colorBgContainer: "rgba(55, 65, 81, 0.9)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
            colorText: "rgba(255, 255, 255, 0.85)",
            colorTextPlaceholder: "rgba(255, 255, 255, 0.45)",
            activeBorderColor: "rgba(96, 165, 180, 0.8)",
            hoverBorderColor: "rgba(148, 163, 184, 0.7)",
        },
    },
};
const ENCODE_MODAL_THEME = {
    components: {
        Modal: MODAL_TOKENS,
        Table: {
            colorBgContainer: "rgba(30, 41, 59, 0.98)",
            colorBorderSecondary: "rgba(100, 116, 139, 0.5)",
            colorText: "rgba(255, 255, 255, 0.85)",
            headerBg: "rgba(45, 55, 72, 0.98)",
            headerColor: "rgba(255, 255, 255, 0.9)",
            rowHoverBg: "rgba(100, 116, 139, 0.15)",
            rowSelectedBg: "rgba(100, 116, 139, 0.25)",
            rowSelectedHoverBg: "rgba(100, 116, 139, 0.35)",
            // Header search and sort icons; antd's light defaults are near-black on this background
            colorIcon: "rgba(255, 255, 255, 0.75)",
            colorIconHover: "rgba(255, 255, 255, 1)",
            colorPrimary: "#00d9ff",
        },
        Button: {
            ...BUTTON_TOKENS,
            primaryColor: "rgba(255, 255, 255, 0.95)",
            colorPrimary: "rgba(100, 116, 139, 0.9)",
            colorPrimaryHover: "rgba(148, 163, 184, 0.95)",
            colorPrimaryActive: "rgba(71, 85, 105, 0.95)",
        },
        Spin: { colorPrimary: "#00d9ff" },
        Pagination: {
            colorPrimary: "#00d9ff",
            colorBgContainer: "rgba(55, 65, 81, 0.9)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
            colorText: "rgba(255, 255, 255, 0.85)",
            colorTextDisabled: "rgba(255, 255, 255, 0.35)",
        },
        Checkbox: {
            colorPrimary: "rgba(100, 116, 139, 0.9)",
            colorBgContainer: "rgba(55, 65, 81, 0.6)",
            colorBorder: "rgba(100, 116, 139, 0.6)",
            colorWhite: "#fff",
            // Rows of tracks already imported are locked: a light tick on a slate box
            colorTextDisabled: "rgba(255, 255, 255, 0.7)",
            colorBgContainerDisabled: "rgba(100, 116, 139, 0.45)",
        },
    },
};
const PANEL_CARD_STYLE: React.CSSProperties = {
    background: "rgba(30, 41, 59, 0.95)",
    border: "1px solid rgba(100, 116, 139, 0.5)",
    color: "#fff",
    borderRadius: "8px",
};
const DOWN_ICON = <DownOutlined style={{ color: "rgba(255, 255, 255, 0.45)" }} />;

interface CameraFlight {
    start: number;
    duration: number;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    fromDir: THREE.Vector3;
    rotation: THREE.Quaternion; // fromDir -> toDir
    fromDistance: number;
    toDistance: number;
    fromUp: THREE.Vector3;
    toUp: THREE.Vector3;
}

function prefersReducedMotion() {
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const trackColor = (index: number) => TRACK_COLORS[index % TRACK_COLORS.length];

function hexToRgba(hex: string, alpha: number) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Name a track goes by in formulas. */
function formulaTrackName(track: AddedTrack): string {
    return track.type === "initial" ? track.name : track.Target || track.AssayType || track.id;
}

function findTrackIdByName(tracks: AddedTrack[], name: string): string | null {
    const n = name.toLowerCase();
    const track = tracks.find((t) => t.type === "initial"
        ? t.name.toLowerCase().includes(n)
        : Boolean(t.Target?.toLowerCase().includes(n) || t.AssayType?.toLowerCase().includes(n)));
    return track?.id ?? null;
}

// Sample rows under a combination are keyed "combo-{idx}-subtype-{stIdx}" (the subtype's medoid) or
// "combo-{idx}-outlier-{sampleId}".
function resolveCombinationSampleKey(
    key: string,
    structures: Record<string, CombinationStructureAnalysisResponse | null>
): { comboIdx: number; sampleId: number; isOutlier: boolean } | null {
    const match = key.match(/^combo-(\d+)-(subtype|outlier)-(\d+)$/);
    if (!match) return null;
    const comboIdx = parseInt(match[1], 10);
    const structure = structures[`combo-${comboIdx}`];
    if (!structure?.success) return null;
    const value = parseInt(match[3], 10);
    if (match[2] === "outlier") {
        return structure.outlier_sample_indices.includes(value) ? { comboIdx, sampleId: value, isOutlier: true } : null;
    }
    const subtype = structure.subtypes[value];
    return subtype ? { comboIdx, sampleId: subtype.medoid_sample_index, isOutlier: false } : null;
}

function OutlierTag() {
    return (
        <span style={{
            fontSize: "9px",
            lineHeight: "14px",
            padding: "0 4px",
            borderRadius: "3px",
            color: "#fbbf24",
            border: "1px solid rgba(251, 191, 36, 0.6)",
            flexShrink: 0,
        }}>
            Outlier
        </span>
    );
}

// How well a subtype survives 80% subsampling, shown on every subtype of a split combination so an
// unstable one is not read as a finding.
const STABILITY_TAGS: Record<string, { text: string; color: string; border: string; meaning: string }> = {
    stable: { text: "Stable", color: "#4ade80", border: "rgba(74, 222, 128, 0.6)", meaning: "reappears when the structures are resampled" },
    borderline: { text: "Borderline", color: "#fbbf24", border: "rgba(251, 191, 36, 0.6)", meaning: "a pattern, but its members change when the structures are resampled" },
    unstable: { text: "Unstable", color: "#f87171", border: "rgba(248, 113, 113, 0.6)", meaning: "does not reappear when the structures are resampled; not to be interpreted" },
};

function StabilityTag({ label, score }: { label?: string; score?: number | null }) {
    const tag = label ? STABILITY_TAGS[label] : undefined;
    if (!tag) return null;
    return (
        <span
            title={`Stability ${score != null ? score.toFixed(2) : ""}: ${tag.meaning}`}
            style={{
                fontSize: "9px",
                lineHeight: "14px",
                padding: "0 4px",
                borderRadius: "3px",
                color: tag.color,
                border: `1px solid ${tag.border}`,
                flexShrink: 0,
            }}
        >
            {tag.text}
        </span>
    );
}

// Formula score, as in Scripts/track_extraction.ipynb: log2 -> robust z -> sigmoid.
const ROBUST_SCALE_FLOOR = 1e-8;

function percentile(arr: number[], p: number): number {
    const a = [...arr].filter(v => Number.isFinite(v)).sort((x, y) => x - y);
    if (a.length === 0) return 0;
    const idx = (p / 100) * (a.length - 1);
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? a[lo] : a[lo] + (idx - lo) * (a[hi] - a[lo]);
}

/**
 * Robust z-score, or null for a track that is constant over the region. A sparse track (a few peaks
 * over a flat background) has a MAD of zero, which would saturate every peak, so the scale falls back
 * to the mean absolute deviation.
 */
function robustZ(x: number[]): number[] | null {
    const arr = x.map(v => Number.isFinite(v) ? v : 0);
    if (arr.length === 0) return null;
    const med = percentile(arr, 50);
    const absDev = arr.map(v => Math.abs(v - med));
    let scale = percentile(absDev, 50);
    if (scale < ROBUST_SCALE_FLOOR) scale = absDev.reduce((sum, v) => sum + v, 0) / absDev.length;
    if (scale < ROBUST_SCALE_FLOOR) return null;
    return arr.map(v => (v - med) / scale);
}

function sigmoid(z: number[]): number[] {
    return z.map(v => 1 / (1 + Math.exp(-Math.max(-60, Math.min(60, v)))));
}

/** Relative signal score per bin of a non-negative track, or null for a constant track. */
function trackScore(raw: number[]): number[] | null {
    const z = robustZ(raw.map(v => Math.log2((Number.isFinite(v) ? Math.max(0, v) : 0) + 1)));
    return z == null ? null : sigmoid(z);
}

/**
 * Formula score Π s(must) · Π (1 - s(not)) over the raw tracks. A constant track ranks no bin above
 * another, and any fixed score would be wrong on one side, so it is left out and reported in
 * `excluded`; with every track excluded there is no score.
 */
function computeFormulaScore(
    trackRaw: Record<string, number[]>,
    must: string[],
    not: string[],
): { score: number[] | null; excluded: string[] } {
    const used = [...new Set([...must, ...not])];
    if (used.length === 0 || used.some(k => !trackRaw[k]?.length)) return { score: null, excluded: [] };
    const len = trackRaw[used[0]].length;
    if (used.some(k => trackRaw[k].length !== len)) return { score: null, excluded: [] };
    const scores: Record<string, number[]> = {};
    const excluded: string[] = [];
    for (const k of used) {
        const s = trackScore(trackRaw[k]);
        if (s == null) excluded.push(k);
        else scores[k] = s;
    }
    if (excluded.length === used.length) return { score: null, excluded };
    const score = Array.from({ length: len }, (_, i) => {
        let v = 1;
        for (const k of must) if (scores[k]) v *= scores[k][i];
        for (const k of not) if (scores[k]) v *= 1 - scores[k][i];
        return v;
    });
    return { score, excluded };
}

/** Beads in chain order with the value of each named track at their bin (0 where missing). */
function matchBeadsToTracks(positions: Vec3[], tracks: Record<string, number[]>, trackNames: string[]): BeadData[] {
    return positions.map((position, beadIndex) => ({
        position,
        trackValues: trackNames.map((name) => {
            const value = tracks[name]?.[beadIndex];
            return value !== undefined && Number.isFinite(value) ? value : 0;
        }),
    }));
}

function applyGamma(beads: BeadData[], gamma: number): BeadData[] {
    return beads.map((bead) => ({
        ...bead,
        trackValues: bead.trackValues.map((v) => Math.pow(Math.max(0, v), gamma)),
    }));
}

function mergeEnhancerBins(chromHMMBins: EnhancerBin[], customBins: EnhancerBin[]): EnhancerBin[] {
    const merged = [...chromHMMBins];
    for (const bin of customBins) {
        if (!merged.some((b) => b.start === bin.start && b.end === bin.end)) merged.push(bin);
    }
    return merged.sort((a, b) => a.start - b.start);
}

function sessionContent(session: UploadSession, sampleId: number): DatasetContent {
    const tracks = Object.fromEntries(session.tracks.map((track) => [track.name, { raw: track.raw, normalized: track.data }]));
    return {
        positions: parseBeadPositions(session.positionCsvText, [sampleId]).get(sampleId) ?? [],
        trackSet: { binSize: session.resolution, tracks },
        hicData: session.hicData ?? null,
        chromHMMCsv: session.chromHMMProcessedCsv,
        distanceMatrix: session.distanceMatrixBlob,
        regulationThreshold: session.regulationThreshold ?? EXAMPLE_REGULATION_THRESHOLD,
    };
}

async function fetchExampleHic(path: string): Promise<HicContact[] | null> {
    try {
        const response = await fetch(path);
        if (!response.ok) return null;
        const { contacts } = parseHicCsv(await response.text());
        return contacts.length > 0 ? contacts : null;
    } catch {
        return null;
    }
}

async function fetchExampleContent(
    dataset: DatasetParams,
    onProgress: (progress: number, text: string) => void,
): Promise<DatasetContent> {
    const paths = exampleDataPaths(dataset);
    const positionText = await (await fetch(paths.position)).text();
    const positions = parseBeadPositions(positionText, [dataset.sampleId]).get(dataset.sampleId) ?? [];
    onProgress(78, "Processing tracks data...");
    const tracksJson: ExampleTracksJson = await (await fetch(paths.tracks)).json();
    const tracks: Record<string, TrackBins> = {};
    for (const name of EXAMPLE_TRACK_NAMES) {
        const track = tracksJson.tracks[name];
        if (track) tracks[name] = track;
    }
    onProgress(85, "Building 3D chromosome structure...");
    return {
        positions,
        trackSet: { binSize: tracksJson.region.bin_size, tracks },
        hicData: await fetchExampleHic(paths.hic),
        chromHMMCsv: null,
        distanceMatrix: null,
        regulationThreshold: EXAMPLE_REGULATION_THRESHOLD,
    };
}

/** Text of the position CSV a panel's structures come from. */
async function positionCsvText(sessionId: string | undefined, dataset: Omit<DatasetParams, "sampleId">): Promise<string> {
    if (!sessionId) return (await fetch(exampleDataPaths(dataset).position)).text();
    const session = await getUploadSession(sessionId);
    if (!session) throw new Error("Upload session not found. Please upload again.");
    return session.positionCsvText;
}

/** Buffers of one track pipeline; each owns GPU memory and must be disposed. */
type PipelineGeometries = {
    triangleFill: THREE.BufferGeometry;
    beadHighlight: THREE.BufferGeometry;
    baselineSkeleton: THREE.BufferGeometry;
    radarPolygon: THREE.BufferGeometry;
};

type QuadBuffers = { vertices: number[]; colors: number[]; indices: number[] };

function pushQuad(target: QuadBuffers, a1: THREE.Vector3, a2: THREE.Vector3, b1: THREE.Vector3, b2: THREE.Vector3, color: THREE.Color) {
    const base = target.vertices.length / 3;
    target.vertices.push(a1.x, a1.y, a1.z, a2.x, a2.y, a2.z, b1.x, b1.y, b1.z, b2.x, b2.y, b2.z);
    for (let j = 0; j < 4; j++) target.colors.push(color.r, color.g, color.b);
    target.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
}

function quadGeometry({ vertices, colors, indices }: QuadBuffers): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    return geometry;
}

/**
 * The track pipeline: a white tube through the bead centres, a ring of track vertices around each
 * bead, and per track a ribbon from the ring out to the signal, sampled from one Catmull-Rom curve
 * across all beads, with a lighter patch at each bead. Expensive, so callers memoize it.
 */
function buildPipelineGeometries(
    beads: BeadData[],
    activeTrackIndices: number[],
    trackColorOverride?: string,
): PipelineGeometries | null {
    if (beads.length < 2) return null;
    const numTracks = activeTrackIndices.length;
    const baselineRadius = 0.8 * 1.05;
    // Bead i lands exactly on sample i * subdivisions of each track curve.
    const subdivisions = 8;
    const globalUp = new THREE.Vector3(0, 0, 1);
    const fallbackUp = new THREE.Vector3(1, 0, 0);

    const rings = beads.map((bead, beadIndex) => {
        const [x, y, z] = bead.position;
        const prev = beads[Math.max(beadIndex - 1, 0)].position;
        const next = beads[Math.min(beadIndex + 1, beads.length - 1)].position;
        const tangent = new THREE.Vector3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
        if (tangent.lengthSq() > 1e-10) tangent.normalize();

        // A fixed reference direction keeps the ring orientation consistent along the chain
        const right = new THREE.Vector3().crossVectors(tangent, globalUp);
        if (right.lengthSq() < 1e-6) right.crossVectors(tangent, fallbackUp);
        if (right.lengthSq() > 1e-10) right.normalize();
        const up = new THREE.Vector3().crossVectors(right, tangent);
        if (up.lengthSq() > 1e-10) up.normalize();

        const ringPoint = (angle: number, radius: number) => {
            const u = Math.cos(angle) * radius;
            const v = Math.sin(angle) * radius;
            return new THREE.Vector3(x + right.x * u + up.x * v, y + right.y * u + up.y * v, z + right.z * u + up.z * v);
        };
        const baseline: THREE.Vector3[] = [];
        const actual: THREE.Vector3[] = [];
        activeTrackIndices.forEach((trackIndex, i) => {
            const angle = (i / numTracks) * Math.PI * 2;
            const value = bead.trackValues[trackIndex];
            baseline.push(ringPoint(angle, baselineRadius));
            actual.push(ringPoint(angle, baselineRadius + (Number.isFinite(value) ? value : 0) * MAX_RIBBON_RADIUS));
        });
        return { baseline, actual };
    });

    const skeletonCurve = new THREE.CatmullRomCurve3(beads.map((bead) => new THREE.Vector3(...bead.position)), false, "catmullrom", 0.3);
    const baselineSkeleton = new THREE.TubeGeometry(skeletonCurve, beads.length * 20, 0.5, 8, false);

    const fill: QuadBuffers = { vertices: [], colors: [], indices: [] };
    const highlight: QuadBuffers = { vertices: [], colors: [], indices: [] };
    const samples = (beads.length - 1) * subdivisions;
    for (let t = 0; t < numTracks; t++) {
        const baseline = new THREE.CatmullRomCurve3(rings.map((ring) => ring.baseline[t]), false, "catmullrom", 0.3).getPoints(samples);
        const actual = new THREE.CatmullRomCurve3(rings.map((ring) => ring.actual[t]), false, "catmullrom", 0.3).getPoints(samples);
        const color = new THREE.Color(trackColorOverride ?? trackColor(activeTrackIndices[t]));
        const hsl = color.getHSL({ h: 0, s: 0, l: 0 });
        const lighter = new THREE.Color().setHSL(hsl.h, hsl.s, hsl.l * 1.5);

        for (let i = 0; i < baseline.length - 1; i++) {
            pushQuad(fill, baseline[i], baseline[i + 1], actual[i], actual[i + 1], color);
        }
        // One quad on each side of every bead
        for (let beadIndex = 0; beadIndex < beads.length; beadIndex++) {
            const center = beadIndex * subdivisions;
            for (let i = Math.max(0, center - 1); i <= Math.min(baseline.length - 2, center); i++) {
                pushQuad(highlight, baseline[i], baseline[i + 1], actual[i], actual[i + 1], lighter);
            }
        }
    }

    const outline: number[] = [];
    for (const { baseline } of rings) {
        baseline.forEach((point, t) => {
            const next = baseline[(t + 1) % numTracks];
            outline.push(point.x, point.y, point.z, next.x, next.y, next.z);
        });
    }
    const radarPolygon = new THREE.BufferGeometry();
    radarPolygon.setAttribute("position", new THREE.Float32BufferAttribute(outline, 3));

    return {
        triangleFill: quadGeometry(fill),
        beadHighlight: quadGeometry(highlight),
        baselineSkeleton,
        radarPolygon,
    };
}

function ChromosomePipeline({ beads, enabledTrackIndices, opacity, trackColorOverride }: {
    beads: BeadData[];
    enabledTrackIndices: number[];
    opacity: number;
    trackColorOverride?: string;
}) {
    const geometries = useMemo(
        () => buildPipelineGeometries(beads, enabledTrackIndices, trackColorOverride),
        [beads, enabledTrackIndices, trackColorOverride]
    );

    useEffect(() => () => {
        if (geometries) Object.values(geometries).forEach((geometry) => geometry.dispose());
    }, [geometries]);

    if (!geometries) return null;

    return (
        <group>
            <mesh geometry={geometries.triangleFill}>
                <meshBasicMaterial vertexColors transparent opacity={0.8 * opacity} side={THREE.DoubleSide} />
            </mesh>
            <mesh geometry={geometries.beadHighlight}>
                <meshBasicMaterial vertexColors transparent={opacity < 1} opacity={opacity} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
            <mesh geometry={geometries.baselineSkeleton}>
                <meshStandardMaterial color="#ffffff" transparent opacity={0.9} metalness={0.3} roughness={0.4} />
            </mesh>
            <lineSegments geometry={geometries.radarPolygon}>
                <lineBasicMaterial transparent opacity={0.9 * opacity} />
            </lineSegments>
        </group>
    );
}

/** Cone on the first ("s") or last ("e") bead, its apex pointing along the chain. */
function EndpointMarker({ label, labelPadding, position, towards, beadIndex, onClick, onHover, disablePointerEvents }: {
    label: string;
    labelPadding: string;
    position: Vec3;
    towards?: Vec3;
    beadIndex: number;
    onClick: (beadIndex: number) => void;
    onHover: (beadIndex: number | null) => void;
    disablePointerEvents: boolean;
}) {
    const markerSize = 25;
    const markerHeight = markerSize * 1.2;
    const markerColor = "#999";

    // The cone's apex is +Y in the rotated group; the label sits beyond its base.
    const rotation = useMemo(() => {
        if (!towards) return new THREE.Euler(Math.PI / 2, 0, 0);
        const direction = new THREE.Vector3(towards[0] - position[0], towards[1] - position[1], towards[2] - position[2]).normalize();
        return new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction));
    }, [position, towards]);

    return (
        <group position={position}>
            <group rotation={rotation}>
                <Html
                    position={[0, -(markerHeight + markerSize * 0.6), 0]}
                    center
                    sprite
                    zIndexRange={[220, 120]}
                    style={{ pointerEvents: "none" }}
                >
                    <div style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgba(0, 0, 0, 0.55)",
                        color: "#ffffff",
                        border: "1px solid rgba(255, 255, 255, 0.2)",
                        borderRadius: "6px",
                        padding: labelPadding,
                        fontSize: "12px",
                        fontWeight: 600,
                        lineHeight: 1,
                        letterSpacing: "0.3px",
                        textIndent: "0.3px",
                        textTransform: "uppercase",
                        whiteSpace: "nowrap",
                    }}>
                        {label}
                    </div>
                </Html>
                <mesh
                    position={[0, -markerHeight / 2, 0]}
                    raycast={disablePointerEvents ? SKIP_RAYCAST : MESH_RAYCAST}
                    onClick={(e) => {
                        e.stopPropagation();
                        onClick(beadIndex);
                    }}
                    onPointerOver={() => { if (!disablePointerEvents) onHover(beadIndex); }}
                    onPointerOut={() => { if (!disablePointerEvents) onHover(null); }}
                >
                    <coneGeometry args={[markerSize * 0.5, markerHeight, 6]} />
                    <meshStandardMaterial
                        color={markerColor}
                        metalness={0.4}
                        roughness={0.2}
                        emissive={markerColor}
                        emissiveIntensity={0.3}
                    />
                </mesh>
            </group>
        </group>
    );
}

type BeadInstance = { beadIndex: number; radius: number; color: string };

/** A group of beads drawn in one instanced call: unit sphere, radius in the matrix, colour per instance. */
function BeadInstancedGroup({
    instances,
    beads,
    onBeadClick,
    onBeadHover,
    disablePointerEvents,
}: {
    instances: BeadInstance[];
    beads: BeadData[];
    onBeadClick: (beadIndex: number) => void;
    onBeadHover: (beadIndex: number | null) => void;
    disablePointerEvents: boolean;
}) {
    const meshRef = useRef<THREE.InstancedMesh>(null);

    useLayoutEffect(() => {
        const mesh = meshRef.current;
        if (!mesh) return;
        const transform = new THREE.Object3D();
        const color = new THREE.Color();
        instances.forEach((instance, i) => {
            transform.position.set(...beads[instance.beadIndex].position);
            transform.scale.setScalar(instance.radius);
            transform.updateMatrix();
            mesh.setMatrixAt(i, transform.matrix);
            mesh.setColorAt(i, color.set(instance.color));
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        // Read by frustum culling and the raycaster's early-out
        mesh.computeBoundingSphere();
    }, [instances, beads]);

    if (instances.length === 0) return null;

    return (
        <instancedMesh
            ref={meshRef}
            // r3f compares args element-wise, so the mesh is only rebuilt when the count changes
            args={[undefined, undefined, instances.length]}
            raycast={disablePointerEvents ? SKIP_RAYCAST : INSTANCED_MESH_RAYCAST}
            onClick={(e) => {
                if (e.instanceId == null) return;
                e.stopPropagation();
                onBeadClick(instances[e.instanceId].beadIndex);
            }}
            onPointerOver={(e) => {
                if (disablePointerEvents || e.instanceId == null) return;
                onBeadHover(instances[e.instanceId].beadIndex);
            }}
            onPointerOut={() => { if (!disablePointerEvents) onBeadHover(null); }}
        >
            <sphereGeometry args={[1, 16, 16]} />
            <meshStandardMaterial opacity={BEAD_OPAQUE_OPACITY} metalness={0.3} roughness={0.1} />
        </instancedMesh>
    );
}

/** White bands around an enhancer bead, one per enhancer of its most enriched combination size (max 5). */
function BeadStripes({ position, beadRadius, kValue }: {
    position: Vec3;
    beadRadius: number;
    kValue: number;
}) {
    const totalStripes = Math.min(kValue, 5);
    const maxRange = 1.8;
    // Centred on the equator: an odd count includes it, an even count straddles it
    const yPositions: number[] = [];
    if (totalStripes % 2 === 1) {
        const half = Math.floor(totalStripes / 2);
        const spacing = maxRange / totalStripes;
        for (let i = -half; i <= half; i++) yPositions.push(i * spacing);
    } else {
        const spacing = maxRange / (totalStripes + 1);
        for (let i = 1; i <= totalStripes / 2; i++) yPositions.push(-i * spacing, i * spacing);
        yPositions.sort((a, b) => a - b);
    }

    return (
        <group position={position}>
            {yPositions.map((yOffset, idx) => {
                const stripeY = yOffset * beadRadius;
                const stripeHeight = beadRadius * 0.15;
                const thetaStart = Math.acos((stripeY + stripeHeight / 2) / beadRadius);
                const thetaLength = Math.acos((stripeY - stripeHeight / 2) / beadRadius) - thetaStart;
                return (
                    <mesh key={idx} raycast={SKIP_RAYCAST}>
                        <sphereGeometry args={[beadRadius * 1.001, 64, 32, 0, Math.PI * 2, thetaStart, thetaLength]} />
                        <meshStandardMaterial
                            color="#FFFFFF"
                            emissive="#FFFFFF"
                            emissiveIntensity={0.5}
                            metalness={0.0}
                            roughness={0.7}
                            transparent
                            opacity={0.9}
                            side={THREE.DoubleSide}
                        />
                    </mesh>
                );
            })}
        </group>
    );
}

/** Confirmation bubble anchored to the bead just clicked. */
function AddEnhancerPopup({ position, beadRadius, onConfirm, onCancel }: {
    position: Vec3;
    beadRadius: number;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    return (
        <group position={position}>
            <Html
                position={[beadRadius + 5, beadRadius + 5, 0]}
                style={{
                    transform: "translate3d(0, 0, 0)",
                    pointerEvents: "auto",
                }}
                center={false}
                zIndexRange={[100, 0]}
            >
                <div
                    style={{
                        background: "rgba(30, 41, 59, 0.98)",
                        border: "2px solid rgba(100, 116, 139, 0.6)",
                        borderRadius: "12px",
                        padding: "10px 12px",
                        minWidth: "150px",
                        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.5)",
                        color: "#fff",
                        fontSize: "14px",
                        whiteSpace: "nowrap",
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div style={{ marginBottom: "14px", fontWeight: 600, fontSize: "15px" }}>
                        Add to Enhancer Bins?
                    </div>
                    <div style={{ display: "flex", gap: "12px", justifyContent: "space-between" }}>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onCancel();
                            }}
                            style={{
                                padding: "2px 10px",
                                border: "1px solid rgba(100, 116, 139, 0.6)",
                                borderRadius: "6px",
                                background: "rgba(55, 65, 81, 0.9)",
                                color: "rgba(255, 255, 255, 0.85)",
                                cursor: "pointer",
                                fontSize: "14px",
                                fontWeight: 500,
                            }}
                        >
                            Cancel
                        </button>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onConfirm();
                            }}
                            style={{
                                padding: "8px 18px",
                                border: "1px solid #D8A865",
                                borderRadius: "6px",
                                background: "rgba(216, 168, 101, 0.9)",
                                color: "#fff",
                                cursor: "pointer",
                                fontSize: "14px",
                                fontWeight: 600,
                            }}
                        >
                            Confirm
                        </button>
                    </div>
                </div>
            </Html>
        </group>
    );
}

/** Translucent membrane wrapping the beads of a TAD: their convex hull, padded outwards. */
function TADMembrane({ beads, tadRange }: { beads: BeadData[]; tadRange: TadRange }) {
    const geometry = useMemo(() => {
        const positions = beads
            .slice(Math.max(tadRange.start, 0), tadRange.end)
            .map((bead) => new THREE.Vector3(...bead.position));
        if (positions.length < 4) return null;

        const centroid = new THREE.Vector3();
        positions.forEach((p) => centroid.add(p));
        centroid.divideScalar(positions.length);

        const padding = 8;
        const expandedPoints = positions.map((p) => {
            const dir = new THREE.Vector3().subVectors(p, centroid);
            if (dir.length() < 1e-6) return p.clone().add(new THREE.Vector3(padding, 0, 0));
            return p.clone().add(dir.normalize().multiplyScalar(padding));
        });

        try {
            return new ConvexGeometry(expandedPoints);
        } catch {
            return null;
        }
    }, [beads, tadRange]);

    useEffect(() => () => geometry?.dispose(), [geometry]);

    if (!geometry) return null;

    return (
        <mesh geometry={geometry}>
            <meshPhysicalMaterial
                color="#999999"
                transparent
                opacity={0.18}
                side={THREE.DoubleSide}
                metalness={0.05}
                roughness={0.4}
                depthWrite={false}
                emissive="#999999"
                emissiveIntensity={0.15}
            />
        </mesh>
    );
}

function BeadsDisplay({
    beads,
    selectedBeadIndex,
    onBeadClick,
    onBeadHover,
    hoveredBeadIndex,
    genePositions,
    enhancerBeadIndices,
    chromHMMBeadIndices,
    beadEnrichmentData,
    pendingEnhancerBeadIndex,
    onAddEnhancerConfirm,
    onAddEnhancerCancel,
    disableBeadPointerEvents,
}: {
    beads: BeadData[];
    selectedBeadIndex: number | null;
    onBeadClick: (beadIndex: number) => void;
    onBeadHover: (beadIndex: number | null) => void;
    hoveredBeadIndex: number | null;
    genePositions: number[];
    enhancerBeadIndices: number[];
    chromHMMBeadIndices: number[];
    beadEnrichmentData: Record<number, number>;
    pendingEnhancerBeadIndex: number | null;
    onAddEnhancerConfirm: () => void;
    onAddEnhancerCancel: () => void;
    disableBeadPointerEvents: boolean;
}) {
    const lastIndex = beads.length - 1;
    const geneIndexSet = useMemo(() => new Set(genePositions), [genePositions]);
    const enhancerIndexSet = useMemo(() => new Set(enhancerBeadIndices), [enhancerBeadIndices]);
    const chromHMMIndexSet = useMemo(() => new Set(chromHMMBeadIndices), [chromHMMBeadIndices]);

    // The first and last bead are drawn as cones, everything between them is instanced.
    const { beadInstances, radiiByBeadIndex } = useMemo(() => {
        const instances: BeadInstance[] = [];
        const radii = new Map<number, number>();
        for (let index = 1; index < lastIndex; index++) {
            const isSelected = selectedBeadIndex === index;
            const isGene = geneIndexSet.has(index);
            const isEnhancer = enhancerIndexSet.has(index);
            const isChromHMM = chromHMMIndexSet.has(index);
            const isHovered = hoveredBeadIndex === index;
            const radius = isEnhancer || isHovered || isSelected || isGene || isChromHMM ? BEAD_ENLARGED_RADIUS : BEAD_BASE_RADIUS;
            const color = isSelected ? BEAD_COLOR_HIGHLIGHT
                : isGene ? BEAD_COLOR_GENE
                    : isHovered || isEnhancer ? BEAD_COLOR_HIGHLIGHT
                        : isChromHMM ? BEAD_COLOR_CHROMHMM
                            : BEAD_COLOR_DEFAULT;
            radii.set(index, radius);
            instances.push({ beadIndex: index, radius, color });
        }
        return { beadInstances: instances, radiiByBeadIndex: radii };
    }, [lastIndex, selectedBeadIndex, hoveredBeadIndex, geneIndexSet, enhancerIndexSet, chromHMMIndexSet]);

    const stripedBeads = useMemo(() => {
        const striped: Array<{ beadIndex: number; radius: number; kValue: number }> = [];
        for (let index = 1; index < lastIndex; index++) {
            const kValue = beadEnrichmentData[index];
            if (!enhancerIndexSet.has(index) || !kValue || kValue <= 0) continue;
            striped.push({ beadIndex: index, radius: radiiByBeadIndex.get(index) ?? BEAD_BASE_RADIUS, kValue });
        }
        return striped;
    }, [lastIndex, enhancerIndexSet, beadEnrichmentData, radiiByBeadIndex]);

    const popupBeadIndex =
        pendingEnhancerBeadIndex != null && pendingEnhancerBeadIndex > 0 && pendingEnhancerBeadIndex < lastIndex
            ? pendingEnhancerBeadIndex
            : null;

    return (
        <group>
            {beads.length > 0 && (
                <EndpointMarker
                    label="s"
                    labelPadding="2px 6px 1px 7px"
                    position={beads[0].position}
                    towards={beads[1]?.position}
                    beadIndex={0}
                    onClick={onBeadClick}
                    onHover={onBeadHover}
                    disablePointerEvents={disableBeadPointerEvents}
                />
            )}
            {lastIndex > 0 && (
                <EndpointMarker
                    label="e"
                    labelPadding="2px 5px 1px 7px"
                    position={beads[lastIndex].position}
                    towards={beads[lastIndex - 1].position}
                    beadIndex={lastIndex}
                    onClick={onBeadClick}
                    onHover={onBeadHover}
                    disablePointerEvents={disableBeadPointerEvents}
                />
            )}
            <BeadInstancedGroup
                instances={beadInstances}
                beads={beads}
                onBeadClick={onBeadClick}
                onBeadHover={onBeadHover}
                disablePointerEvents={disableBeadPointerEvents}
            />
            {stripedBeads.map(({ beadIndex, radius, kValue }) => (
                <BeadStripes key={beadIndex} position={beads[beadIndex].position} beadRadius={radius} kValue={kValue} />
            ))}
            {popupBeadIndex != null && (
                <AddEnhancerPopup
                    position={beads[popupBeadIndex].position}
                    beadRadius={radiiByBeadIndex.get(popupBeadIndex) ?? BEAD_BASE_RADIUS}
                    onConfirm={onAddEnhancerConfirm}
                    onCancel={onAddEnhancerCancel}
                />
            )}
        </group>
    );
}

/** Calls onFirstPaint once, on the first frame that has content. */
function FirstFrameNotifier({ onFirstPaint, hasContent }: { onFirstPaint: () => void; hasContent: boolean }) {
    const fired = useRef(false);
    useFrame(() => {
        if (hasContent && !fired.current) {
            fired.current = true;
            onFirstPaint();
        }
    });
    return null;
}

// Fades the <canvas> rather than its wrapper, which carries the scene background, so only the
// structure appears to fade in.
function fadeInCanvas(canvas: HTMLCanvasElement, animate: boolean) {
    canvas.style.transition = "none";
    canvas.style.opacity = animate ? "0" : "1";
    if (!animate) return;
    // The first frame paints at opacity 0, so the change in the second one actually transitions.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        canvas.style.transition = `opacity ${APPEAR_DURATION_MS}ms ease-out`;
        canvas.style.opacity = "1";
    }));
}

/**
 * OrbitControls that open on the structure's best view (see computeBestView) and orbit its centre.
 * The view is fitted once per structure and again when empty space in the canvas is double-clicked;
 * nothing else moves the camera. `rightInsetPx` of the canvas is covered by overlays and kept clear.
 */
function CenteredOrbitControls({
    beads,
    rightInsetPx,
    onOrbitingChange,
}: {
    beads: BeadData[];
    rightInsetPx: number;
    onOrbitingChange: (active: boolean) => void;
}) {
    const orbitingChangeRef = useRef(onOrbitingChange);
    useLayoutEffect(() => {
        orbitingChangeRef.current = onOrbitingChange;
    });

    const invalidate = useThree((state) => state.invalidate);
    const camera = useThree((state) => state.camera);
    const size = useThree((state) => state.size);
    const gl = useThree((state) => state.gl);
    const scene = useThree((state) => state.scene);
    const events = useThree((state) => state.events);
    const controlsRef = useRef<ComponentRef<typeof OrbitControls>>(null);
    const fittedKeyRef = useRef<string | null>(null);
    const resetRequestedRef = useRef(false);
    const flightRef = useRef<CameraFlight | null>(null);
    const gestureActiveRef = useRef(false);
    const lastCameraRef = useRef<{ position: THREE.Vector3; quaternion: THREE.Quaternion; zoom: number } | null>(null);
    const restFramesRef = useRef(0);

    // beads is rebuilt whenever tracks change, with the same coordinates; keying the fit on the
    // coordinates keeps a track change from resetting the camera.
    const geometryKey = useMemo(() => {
        let h = 0;
        beads.forEach((b, i) => {
            h += (i + 1) * (b.position[0] + 3 * b.position[1] + 7 * b.position[2]);
        });
        return `${beads.length}:${h}`;
    }, [beads]);

    // OrbitControls reports "start" on pointer down, before a click can be told from a drag, so only
    // real pointer travel counts as orbiting. The click that ends a drag is stopped here, ahead of
    // r3f's bubble-phase listener, whose delta check misses drags that return to their start point.
    useEffect(() => {
        const el = (events.connected as HTMLElement | undefined) ?? gl.domElement;
        let down: { x: number; y: number } | null = null;
        let dragging = false;
        let eatClick = false;
        const onDown = (e: PointerEvent) => {
            down = { x: e.clientX, y: e.clientY };
            dragging = false;
            eatClick = false;
        };
        const onMove = (e: PointerEvent) => {
            if (!down || dragging) return;
            if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_THRESHOLD_PX) {
                dragging = true;
                orbitingChangeRef.current(true);
            }
        };
        const onUp = () => {
            if (dragging) orbitingChangeRef.current(false);
            eatClick = dragging;
            down = null;
            dragging = false;
        };
        const onClickCapture = (e: MouseEvent) => {
            if (eatClick) e.stopImmediatePropagation();
            eatClick = false;
        };
        el.addEventListener("click", onClickCapture, true);
        el.addEventListener("pointerdown", onDown);
        el.addEventListener("pointermove", onMove);
        el.addEventListener("pointerup", onUp);
        el.addEventListener("pointercancel", onUp);
        return () => {
            if (dragging) orbitingChangeRef.current(false);
            el.removeEventListener("pointerdown", onDown);
            el.removeEventListener("pointermove", onMove);
            el.removeEventListener("pointerup", onUp);
            el.removeEventListener("pointercancel", onUp);
            el.removeEventListener("click", onClickCapture, true);
        };
    }, [events, gl]);

    // Each canvas listens on its own element. Only a miss resets: double-clicking a bead, ribbon or
    // ring keeps the view.
    useEffect(() => {
        const el = gl.domElement;
        const raycaster = new THREE.Raycaster();
        const pointer = new THREE.Vector2();
        const onDoubleClick = (e: MouseEvent) => {
            const rect = el.getBoundingClientRect();
            pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
            raycaster.setFromCamera(pointer, camera);
            const hit = raycaster.intersectObjects(scene.children, true).some(({ object }) => {
                for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
                return true;
            });
            if (!hit) {
                resetRequestedRef.current = true;
                invalidate();
            }
        };
        el.addEventListener("dblclick", onDoubleClick);
        return () => el.removeEventListener("dblclick", onDoubleClick);
    }, [gl, scene, camera, invalidate]);

    useEffect(() => {
        invalidate();
    }, [geometryKey, invalidate]);

    // Moving the principal point to the centre of the uncovered area puts the orbit target there, so
    // the structure both fits and rotates clear of the overlays.
    const insetPx = rightInsetPx < size.width ? rightInsetPx : 0;
    useLayoutEffect(() => {
        if (!(camera instanceof THREE.PerspectiveCamera)) return;
        if (insetPx > 0) camera.setViewOffset(size.width, size.height, insetPx / 2, 0, size.width, size.height);
        else camera.clearViewOffset();
        invalidate();
    }, [camera, size.width, size.height, insetPx, invalidate]);

    // Fitted inside the frame loop, not in an effect: an effect can run after the frame that first
    // shows the new beads, which is the frame FirstFrameNotifier lifts the loading overlay on.
    useFrame(() => {
        const controls = controlsRef.current;
        if (!controls || !(camera instanceof THREE.PerspectiveCamera)) return;

        const isNewStructure = fittedKeyRef.current !== geometryKey;
        if ((isNewStructure || resetRequestedRef.current) && beads.length > 0 && size.width > 0 && size.height > 0) {
            const view = computeBestView(beads.map((b) => b.position), {
                fovDeg: camera.fov,
                aspect: (size.width - insetPx) / size.height,
                margin: BEST_VIEW_MARGIN,
            });
            if (view) {
                fittedKeyRef.current = geometryKey;
                resetRequestedRef.current = false;

                const toTarget = new THREE.Vector3(...view.target);
                const toOffset = new THREE.Vector3(...view.position).sub(toTarget);
                const toUp = new THREE.Vector3(...view.up);
                const animate = !prefersReducedMotion();

                if (isNewStructure) {
                    // Start from the entrance pose right away, so no frame shows the old camera
                    camera.up.copy(toUp);
                    controls.target.copy(toTarget);
                    camera.position.copy(toTarget).addScaledVector(toOffset, animate ? APPEAR_DOLLY_FACTOR : 1);
                    controls.update();
                    fadeInCanvas(gl.domElement, animate);
                }

                const fromOffset = camera.position.clone().sub(controls.target);
                const fromDir = fromOffset.clone().normalize();
                const toDir = toOffset.clone().normalize();
                flightRef.current = animate
                    ? {
                        start: performance.now(),
                        duration: isNewStructure ? APPEAR_DURATION_MS : RESET_DURATION_MS,
                        fromTarget: controls.target.clone(),
                        toTarget,
                        fromDir,
                        rotation: new THREE.Quaternion().setFromUnitVectors(fromDir, toDir),
                        fromDistance: fromOffset.length(),
                        toDistance: toOffset.length(),
                        fromUp: camera.up.clone(),
                        toUp,
                    }
                    : null;
                if (!animate) {
                    camera.up.copy(toUp);
                    controls.target.copy(toTarget);
                    camera.position.copy(toTarget).add(toOffset);
                    controls.update();
                }
            }
        }

        const flight = flightRef.current;
        if (!flight) return;
        const t = Math.min(1, (performance.now() - flight.start) / flight.duration);
        const k = easeOutCubic(t);
        const dir = flight.fromDir.clone().applyQuaternion(new THREE.Quaternion().slerp(flight.rotation, k));
        const up = flight.fromUp.clone().lerp(flight.toUp, k);
        camera.up.copy(up.lengthSq() > 1e-6 ? up.normalize() : flight.toUp);
        controls.target.lerpVectors(flight.fromTarget, flight.toTarget, k);
        camera.position.copy(controls.target).addScaledVector(dir, THREE.MathUtils.lerp(flight.fromDistance, flight.toDistance, k));
        controls.update();
        if (t >= 1) flightRef.current = null;
        invalidate();
    });

    // Frame pacing under frameloop="demand": paint for the whole gesture, then for as long as the
    // camera still moves (damping, the zoom that follows a wheel event), plus a few frames so the
    // resting pose is shown. OrbitControls' own "change" events go quiet before damping ends.
    useFrame(() => {
        const last = lastCameraRef.current;
        const moved =
            last === null ||
            last.position.distanceToSquared(camera.position) > CAMERA_REST_EPS ||
            8 * (1 - Math.abs(last.quaternion.dot(camera.quaternion))) > CAMERA_REST_EPS ||
            last.zoom !== camera.zoom;

        if (last === null) {
            lastCameraRef.current = {
                position: camera.position.clone(),
                quaternion: camera.quaternion.clone(),
                zoom: camera.zoom,
            };
        } else {
            last.position.copy(camera.position);
            last.quaternion.copy(camera.quaternion);
            last.zoom = camera.zoom;
        }

        if (gestureActiveRef.current || moved) {
            restFramesRef.current = CAMERA_REST_FRAMES;
            invalidate();
        } else if (restFramesRef.current > 0) {
            restFramesRef.current -= 1;
            invalidate();
        }
    });

    return (
        <OrbitControls
            ref={controlsRef}
            onStart={() => {
                flightRef.current = null; // the user takes over mid-flight
                gestureActiveRef.current = true;
                invalidate(); // starts the loop; the frame hook above keeps it going
            }}
            onEnd={() => {
                gestureActiveRef.current = false;
            }}
        />
    );
}

function ChromosomeScene({
    beads,
    selectedBeadIndex,
    onBeadClick,
    onBeadHover,
    hoveredBeadIndex,
    genePositions,
    enhancerBeadIndices,
    chromHMMBeadIndices,
    showCombinationRings,
    beadEnrichmentData,
    significantCombinations,
    hoveredRingIndex,
    onRingHover,
    selectedCombinationKeys,
    enabledTrackIndices,
    pipelineBeads,
    pipelineTrackColorOverride,
    pipelineOpacity,
    pendingEnhancerBeadIndex,
    onAddEnhancerConfirm,
    onAddEnhancerCancel,
    highlightedTADRange,
    rightInsetPx = 0,
    onFirstPaint,
}: {
    beads: BeadData[];
    selectedBeadIndex: number | null;
    onBeadClick: (beadIndex: number) => void;
    onBeadHover: (beadIndex: number | null) => void;
    hoveredBeadIndex: number | null;
    genePositions: number[];
    enhancerBeadIndices: number[];
    chromHMMBeadIndices: number[];
    /** "Show Results": hides only the combination rings; k stripes and enhancer beads stay. */
    showCombinationRings: boolean;
    beadEnrichmentData: Record<number, number>;
    significantCombinations: SignificantCombination[];
    hoveredRingIndex: number | null;
    onRingHover: (index: number | null) => void;
    selectedCombinationKeys: string[];
    enabledTrackIndices: number[];
    /** Beads the track pipeline is drawn from, when they differ from `beads` (gamma, formula score). */
    pipelineBeads?: BeadData[];
    pipelineTrackColorOverride?: string;
    pipelineOpacity: number;
    pendingEnhancerBeadIndex: number | null;
    onAddEnhancerConfirm: () => void;
    onAddEnhancerCancel: () => void;
    highlightedTADRange: TadRange | null;
    /** Width covered by overlays along the canvas' right edge, which the camera fit keeps clear. */
    rightInsetPx?: number;
    onFirstPaint?: () => void;
}) {
    const [orbitInteracting, setOrbitInteracting] = useState(false);
    const hoverClearRef = useRef({ onBeadHover, onRingHover });
    useLayoutEffect(() => {
        hoverClearRef.current = { onBeadHover, onRingHover };
    });

    const handleOrbitingChange = useCallback((active: boolean) => {
        setOrbitInteracting(active);
        if (active) {
            hoverClearRef.current.onBeadHover(null);
            hoverClearRef.current.onRingHover(null);
        }
    }, []);

    // Ring tubes are heavy geometry with GPU buffers: built once per input change and disposed.
    const combinationRings = useMemo(() => {
        const rings: Array<{ originalIdx: number; geometry: THREE.TubeGeometry }> = [];
        if (!showCombinationRings) return rings;

        significantCombinations.forEach((combination, originalIdx) => {
            if (!selectedCombinationKeys.includes(`combo-${originalIdx}`)) return;
            const points = combination.bead_ids
                .filter((beadIdx) => beads[beadIdx] !== undefined)
                .map((beadIdx) => new THREE.Vector3(...beads[beadIdx].position));
            if (points.length < 2) return;

            // Two beads get an elliptical loop through both
            let curvePoints = points;
            if (points.length === 2) {
                const [p1, p2] = points;
                const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
                const dir = new THREE.Vector3().subVectors(p2, p1);
                if (dir.lengthSq() < 1e-10) return;
                dir.normalize();
                const perp = new THREE.Vector3(-dir.y, dir.x, dir.z);
                if (perp.lengthSq() > 1e-10) perp.normalize().multiplyScalar(8);
                curvePoints = [p1, mid.clone().add(perp), p2, mid.clone().sub(perp)];
            }

            const curve = new THREE.CatmullRomCurve3(curvePoints, true, "catmullrom", 0.2);
            rings.push({
                originalIdx,
                geometry: new THREE.TubeGeometry(curve, curvePoints.length * 64, 1, 16, true),
            });
        });
        return rings;
    }, [showCombinationRings, significantCombinations, selectedCombinationKeys, beads]);

    useEffect(() => () => {
        combinationRings.forEach((ring) => ring.geometry.dispose());
    }, [combinationRings]);

    return (
        <>
            <group>
                {onFirstPaint && <FirstFrameNotifier onFirstPaint={onFirstPaint} hasContent={beads.length > 0} />}
                <BeadsDisplay
                    beads={beads}
                    selectedBeadIndex={selectedBeadIndex}
                    onBeadClick={onBeadClick}
                    onBeadHover={onBeadHover}
                    hoveredBeadIndex={hoveredBeadIndex}
                    genePositions={genePositions}
                    enhancerBeadIndices={enhancerBeadIndices}
                    chromHMMBeadIndices={chromHMMBeadIndices}
                    beadEnrichmentData={beadEnrichmentData}
                    pendingEnhancerBeadIndex={pendingEnhancerBeadIndex}
                    onAddEnhancerConfirm={onAddEnhancerConfirm}
                    onAddEnhancerCancel={onAddEnhancerCancel}
                    disableBeadPointerEvents={orbitInteracting}
                />
                {highlightedTADRange && <TADMembrane beads={beads} tadRange={highlightedTADRange} />}
                <ChromosomePipeline
                    beads={pipelineBeads ?? beads}
                    enabledTrackIndices={enabledTrackIndices}
                    trackColorOverride={pipelineTrackColorOverride}
                    opacity={pipelineOpacity}
                />
                {combinationRings.map(({ originalIdx, geometry }) => {
                    const color = RING_COLORS[originalIdx % RING_COLORS.length];
                    const isHovered = hoveredRingIndex === originalIdx;
                    return (
                        <mesh
                            key={originalIdx}
                            geometry={geometry}
                            raycast={orbitInteracting ? SKIP_RAYCAST : MESH_RAYCAST}
                            onPointerOver={() => { if (!orbitInteracting) onRingHover(originalIdx); }}
                            onPointerOut={() => { if (!orbitInteracting) onRingHover(null); }}
                        >
                            <meshStandardMaterial
                                color={color}
                                emissive={color}
                                emissiveIntensity={isHovered ? 1.2 : 0.8}
                                metalness={0.3}
                                roughness={0.4}
                                transparent
                                opacity={hoveredRingIndex !== null && !isHovered ? 0.2 : 0.9}
                            />
                        </mesh>
                    );
                })}
                <ambientLight intensity={1} />
                <directionalLight position={[10, 10, 5]} intensity={1.5} />
                <directionalLight position={[-10, -10, 5]} intensity={1.2} />
                <pointLight position={[10, -10, 10]} intensity={0.8} />
                <pointLight position={[-10, 10, 10]} intensity={0.8} />
                <pointLight position={[0, 0, 15]} intensity={1.0} />
            </group>
            <CenteredOrbitControls beads={beads} rightInsetPx={rightInsetPx} onOrbitingChange={handleOrbitingChange} />
        </>
    );
}

/** TADs of a distance matrix: insulation score over a sliding window, boundaries at its local maxima. */
function detectTADs(distMatrix: number[][], windowSize = 5): TadRange[] {
    const numBeads = distMatrix.length;
    const insulation: number[] = [];
    for (let i = 0; i < numBeads; i++) {
        if (i < windowSize || i > numBeads - windowSize) {
            insulation.push(NaN);
            continue;
        }
        let sum = 0;
        let count = 0;
        for (let row = i - windowSize; row < i; row++) {
            for (let col = i; col < i + windowSize; col++) {
                sum += distMatrix[row][col];
                count++;
            }
        }
        insulation.push(sum / count);
    }

    const boundaries = [0];
    for (let i = 1; i < insulation.length - 1; i++) {
        if (insulation[i] > insulation[i - 1] && insulation[i] > insulation[i + 1]) boundaries.push(i);
    }
    boundaries.push(numBeads);

    const tads: TadRange[] = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
        if (boundaries[i + 1] - boundaries[i] > 2) tads.push({ start: boundaries[i], end: boundaries[i + 1] });
    }
    return tads;
}

const sameTad = (a: TadRange | null | undefined, b: TadRange) => a?.start === b.start && a?.end === b.end;

/** Box of a TAD on an n x n heatmap with the given cell size; TADs sit in the top-left half of the y-flipped canvas. */
const tadRect = ({ start, end }: TadRange, n: number, cell: number) => ({
    x: start * cell,
    y: (n - end) * cell,
    side: (end - start) * cell,
});

/** Single-hue scale from dark teal (0) to bright white-blue (1). */
function heatmapColorScale(t: number): string {
    const s = Math.min(1, Math.max(0, t));
    const r = Math.round(6 + (224 - 6) * s);
    const g = Math.round(78 + (242 - 78) * s);
    const b = Math.round(101 + (255 - 101) * s);
    return `rgb(${r},${g},${b})`;
}

/**
 * Pairwise bead distances in the top-left half, Hi-C contact frequencies (where available) in the
 * bottom-right half, with the detected TADs outlined; clicking a TAD highlights it in the 3D view.
 */
function BeadDistanceHeatmap({
    beads,
    size = BEAD_DISTANCE_HEATMAP_SIZE_PX,
    hoveredBeadIndex,
    viewKey,
    highlightedTAD,
    onTADClick,
    hicData,
    startValue,
    endValue,
    binSize,
    visible,
}: {
    beads: BeadData[];
    size?: number;
    hoveredBeadIndex: number | null;
    viewKey: string;
    highlightedTAD: TadRange | undefined;
    onTADClick: (viewKey: string, tad: TadRange | null) => void;
    hicData: HicContact[] | null;
    startValue: number;
    endValue: number;
    binSize: number;
    visible: boolean;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // Contact frequency of each bead pair, in both orientations
    const hicFrequency = useMemo(() => {
        const frequency = new Map<string, number>();
        if (!hicData || binSize <= 0) return frequency;
        const maxBin = endValue > startValue ? Math.floor((endValue - startValue) / binSize) : 0;
        for (const { ibp, jbp, fq } of hicData) {
            const bi = Math.floor((ibp - startValue) / binSize);
            const bj = Math.floor((jbp - startValue) / binSize);
            if (bi >= 0 && bj >= 0 && bi < maxBin && bj < maxBin) {
                frequency.set(`${bi},${bj}`, fq);
                frequency.set(`${bj},${bi}`, fq);
            }
        }
        return frequency;
    }, [hicData, startValue, endValue, binSize]);

    const { matrix, minVal, maxVal } = useMemo(() => {
        const n = beads.length;
        if (n < 2) return { matrix: [] as number[][], minVal: 0, maxVal: 1 };
        const mat: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
        let minD = Infinity;
        let maxD = -Infinity;
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                const [xi, yi, zi] = beads[i].position;
                const [xj, yj, zj] = beads[j].position;
                const d = Math.sqrt((xi - xj) ** 2 + (yi - yj) ** 2 + (zi - zj) ** 2);
                mat[i][j] = mat[j][i] = d;
                if (d > 0) {
                    minD = Math.min(minD, d);
                    maxD = Math.max(maxD, d);
                }
            }
        }
        return {
            matrix: mat,
            minVal: minD === Infinity ? 0 : minD,
            maxVal: maxD === -Infinity ? 1 : maxD,
        };
    }, [beads]);

    const tadIntervals = useMemo(() => (matrix.length < 10 ? [] : detectTADs(matrix)), [matrix]);

    const n = matrix.length;
    const cell = n > 0 ? size / n : 0;

    // The n² cells are painted once into an offscreen canvas, so hover only redraws the overlay.
    const baseLayer = useMemo(() => {
        if (n === 0 || size <= 0) return null;
        const offscreen = document.createElement("canvas");
        offscreen.width = size;
        offscreen.height = size;
        const ctx = offscreen.getContext("2d");
        if (!ctx) return null;

        const range = maxVal * 0.25 - minVal || 1;
        // Short distances and weak contacts are dark, long distances and strong contacts bright
        const distanceColor = (d: number) => heatmapColorScale(range > 0 ? (d - minVal) / range : 0);
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                const fq = i <= j ? hicFrequency.get(`${i},${j}`) : undefined;
                ctx.fillStyle = fq !== undefined ? heatmapColorScale(fq / 0.3) : distanceColor(matrix[i][j]);
                // y is flipped, so the diagonal runs from bottom-left to top-right
                ctx.fillRect(j * cell, (n - 1 - i) * cell, cell + 0.5, cell + 0.5);
            }
        }
        return offscreen;
    }, [n, cell, matrix, minVal, maxVal, size, hicFrequency]);

    useEffect(() => {
        const ctx = canvasRef.current?.getContext("2d");
        if (!ctx || !baseLayer) return;

        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(baseLayer, 0, 0);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(size, 0);
        ctx.lineTo(0, size);
        ctx.closePath();
        ctx.clip();
        ctx.setLineDash([]);
        for (const tad of tadIntervals) {
            const isHighlighted = sameTad(highlightedTAD, tad);
            const { x, y, side } = tadRect(tad, n, cell);
            ctx.lineWidth = isHighlighted ? 3 : 1;
            ctx.strokeStyle = isHighlighted ? "#333333" : "#ffffff";
            ctx.strokeRect(x, y, side, side);
        }
        ctx.restore();

        if (hoveredBeadIndex != null && hoveredBeadIndex >= 0 && hoveredBeadIndex < n) {
            const cx = (hoveredBeadIndex + 0.5) * cell;
            const cy = (n - 1 - hoveredBeadIndex + 0.5) * cell;
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 3;
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(cx, 0);
            ctx.lineTo(cx, size);
            ctx.moveTo(0, cy);
            ctx.lineTo(size, cy);
            ctx.stroke();
            ctx.setLineDash([]);
        }
    }, [baseLayer, size, n, cell, hoveredBeadIndex, tadIntervals, highlightedTAD]);

    const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const tad = tadIntervals.find((t) => {
            const { x, y, side } = tadRect(t, n, cell);
            return px >= x && px <= x + side && py >= y && py <= y + side;
        });
        if (tad) onTADClick(viewKey, sameTad(highlightedTAD, tad) ? null : tad);
    };

    if (beads.length < 2) return null;

    return (
        <div
            className={visible ? "overlay-toggle" : "overlay-toggle overlay-toggle--hidden"}
            style={{
                transformOrigin: "bottom right",
                position: "absolute",
                bottom: "10px",
                right: "10px",
                background: "rgba(30, 41, 59, 0.95)",
                border: "1px solid rgba(100, 116, 139, 0.5)",
                borderRadius: "6px",
                padding: "6px",
                zIndex: 900,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "4px",
            }}
        >
            <canvas
                ref={canvasRef}
                width={size}
                height={size}
                style={{ display: "block", borderRadius: "4px", cursor: "pointer" }}
                onClick={handleCanvasClick}
            />
        </div>
    );
}

function LoadingCover({ label, compact = false, style }: { label: string; compact?: boolean; style?: React.CSSProperties }) {
    return (
        <div
            style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                background: SCENE_BACKGROUND,
                ...style,
            }}
        >
            <div className="loading-indicator-3d" />
            <div style={{ marginTop: compact ? "8px" : "14px", color: "rgba(255,255,255,0.7)", fontSize: compact ? "10px" : "13px" }}>
                {label}
            </div>
        </div>
    );
}

function SliderHeader({ label, value }: { label: string; value: React.ReactNode }) {
    return (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.7)" }}>{label}</span>
            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)" }}>{value}</span>
        </div>
    );
}

const BEAD_LEGEND = [
    { color: BEAD_COLOR_HIGHLIGHT, label: "Hovered / Selected Bead" },
    { color: BEAD_COLOR_GENE, label: "Gene / Promoter" },
    { color: BEAD_COLOR_CHROMHMM, label: "ChromHMM Beads" },
];

const allowMoveDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
};

interface ViewerPanelProps {
    sessionId?: string;
    cellLine: string;
    chrId: string;
    startValue: number;
    endValue: number;
    sampleId: number;
    viewKey: string;
    gammaValue: number;
    onGammaChange: (value: number) => void;
    onSampleChange: (sampleId: number) => void;
    showInfoPanel: boolean;
    showHeatmap: boolean;
    /** Set on the side-by-side comparison panel, which then shows a close button. */
    onClose?: () => void;
}

const ENCODE_MENU_ITEMS = ENCODE_TABLES.map(({ key, label }) => ({ key, label }));

function disabledAwareStyle(disabled: boolean): React.CSSProperties {
    return {
        background: disabled ? "rgba(55, 65, 81, 0.5)" : "rgba(55, 65, 81, 0.9)",
        borderColor: "rgba(100, 116, 139, 0.6)",
        color: disabled ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.85)",
    };
}

function ChromosomeViewerPanel({
    sessionId,
    cellLine,
    chrId,
    startValue,
    endValue,
    sampleId,
    viewKey: panelViewKey,
    gammaValue,
    onGammaChange,
    onSampleChange,
    showInfoPanel,
    showHeatmap,
    onClose,
}: ViewerPanelProps) {
    const isComparisonPanel = onClose !== undefined;
    const { isLoading: globalLoading, updateProgress, finishLoading } = useLoading();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selectedBeadIndex, setSelectedBeadIndex] = useState<number | null>(null);
    // Scoped by view (this panel or one of its comparison samples), like hoveredRing
    const [hoveredBead, setHoveredBead] = useState<{ viewKey: string; beadIndex: number } | null>(null);
    const [genes, setGenes] = useState<Gene[]>([]);
    const [genesLoading, setGenesLoading] = useState(false);
    const [selectedGene, setSelectedGene] = useState<string | undefined>(undefined);
    const [tssMode, setTssMode] = useState(false);

    const [beadPositions, setBeadPositions] = useState<Vec3[]>([]);
    const [trackSet, setTrackSet] = useState<TrackSet | null>(null);
    const [hicData, setHicData] = useState<HicContact[] | null>(null);
    const [uploadChromHMMCsv, setUploadChromHMMCsv] = useState<string | null>(null);
    const [exampleChromHMMCsv, setExampleChromHMMCsv] = useState<string | null>(null);
    const [uploadDistanceMatrixBlob, setUploadDistanceMatrixBlob] = useState<Blob | null>(null);
    const [regulationThreshold, setRegulationThreshold] = useState(EXAMPLE_REGULATION_THRESHOLD);
    const [rankedSamples, setRankedSamples] = useState<RankedSample[]>([]);
    const [rankedSamplesLoading, setRankedSamplesLoading] = useState(false);
    const [selectedChromHMMState, setSelectedChromHMMState] = useState<string | undefined>(undefined);

    const [encodeTracks, setEncodeTracks] = useState<EncodeAddedTrack[]>([]);
    const [encodeBins, setEncodeBins] = useState<Record<string, TrackBins>>({});
    const [encodeTracksLoading, setEncodeTracksLoading] = useState<Set<string>>(new Set());
    const [disabledTrackIds, setDisabledTrackIds] = useState<Set<string>>(new Set());
    const [trackIdsInMustBox, setTrackIdsInMustBox] = useState<string[]>([]);
    const [trackIdsInNotBox, setTrackIdsInNotBox] = useState<string[]>([]);
    const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
    const [customFormulas, setCustomFormulas] = useState<FormulaItem[]>([]);
    const [showAddFormulaModal, setShowAddFormulaModal] = useState(false);
    const [addFormulaName, setAddFormulaName] = useState("");
    const [pipelineOpacity, setPipelineOpacity] = useState(1);
    const [trackTableModalVisible, setTrackTableModalVisible] = useState(false);
    const [trackDataSource, setTrackDataSource] = useState<EncodeTrack[]>([]);
    const [selectedTrackData, setSelectedTrackData] = useState<EncodeTrack[]>([]);
    const [searchedColumn, setSearchedColumn] = useState("");
    const [tableKey, setTableKey] = useState(0);
    const searchInput = useRef<InputRef>(null);

    const [selectedEnhancerBins, setSelectedEnhancerBins] = useState<number[]>([]);
    const [customEnhancerBins, setCustomEnhancerBins] = useState<EnhancerBin[]>([]);
    const [pendingEnhancerBeadIndex, setPendingEnhancerBeadIndex] = useState<number | null>(null);
    const [enhancerBinsPopoverOpen, setEnhancerBinsPopoverOpen] = useState(false);
    const [enhancerAnalysisLoading, setEnhancerAnalysisLoading] = useState(false);
    const [hasAnalysis, setHasAnalysis] = useState(false);
    const [showAnalysisResult, setShowAnalysisResult] = useState(false);
    const [beadEnrichmentData, setBeadEnrichmentData] = useState<Record<number, number>>({});
    const [significantCombinations, setSignificantCombinations] = useState<SignificantCombination[]>([]);
    // Scoped by view, so hovering a ring dims only the rings of that view
    const [hoveredRing, setHoveredRing] = useState<{ viewKey: string; index: number } | null>(null);
    const [availableKValues, setAvailableKValues] = useState<number[]>([]);
    const [selectedCombinationKeys, setSelectedCombinationKeys] = useState<string[]>([]);
    const [kValuesPopoverOpen, setKValuesPopoverOpen] = useState(false);
    const [combinationStructureData, setCombinationStructureData] = useState<Record<string, CombinationStructureAnalysisResponse | null>>({});
    const [loadingCombinationKey, setLoadingCombinationKey] = useState<string | null>(null);
    const [expandedKKeys, setExpandedKKeys] = useState<string[]>([]);
    const [expandedComboKeys, setExpandedComboKeys] = useState<string[]>([]);
    const [selectedSubtypeKeys, setSelectedSubtypeKeys] = useState<Set<string>>(new Set());
    // Combinations whose sample rows just replaced "Loading...". Their rows animate in only briefly:
    // the virtualised tree remounts rows on scroll and would replay a permanent animation.
    const [justLoadedComboKeys, setJustLoadedComboKeys] = useState<Set<string>>(new Set());

    const [showSampleComparison, setShowSampleComparison] = useState(false);
    const [comparisonPositions, setComparisonPositions] = useState<Record<string, Vec3[]>>({});
    const [loadingSamples, setLoadingSamples] = useState<Set<string>>(new Set());
    const [highlightedTADByView, setHighlightedTADByView] = useState<Record<string, TadRange>>({});
    const viewerContainerRef = useRef<HTMLDivElement>(null);
    // The drawer width is applied to the DOM directly, not kept in state (see applyComparisonWidth)
    const comparisonDrawerRef = useRef<HTMLDivElement | null>(null);
    const comparisonWidthPctRef = useRef(COMPARISON_MIN_WIDTH_PCT);
    const isDraggingComparisonRef = useRef(false);
    const comparisonResizeRafRef = useRef<number | null>(null);
    const bodyStyleBeforeResizeRef = useRef<{ cursor: string; userSelect: string } | null>(null);

    // Collapsed, the control panel shows only the sample picker.
    const [controlsExpanded, setControlsExpanded] = useState(true);
    // While it animates, sub-pixel row heights overflow the panel by a pixel or two; scrolling stays
    // off meanwhile, so no scrollbar flashes and shifts the full-width controls.
    const [controlsAnimating, setControlsAnimating] = useState(false);
    const controlsAnimTimerRef = useRef<number | null>(null);

    const binSize = trackSet?.binSize ?? DEFAULT_RESOLUTION;
    const distanceMatrixMissing = Boolean(sessionId && !uploadDistanceMatrixBlob);
    const chromHMMCsv = sessionId ? uploadChromHMMCsv : exampleChromHMMCsv;

    const toggleControls = useCallback(() => {
        setControlsAnimating(true);
        setControlsExpanded((v) => !v);
        if (controlsAnimTimerRef.current != null) window.clearTimeout(controlsAnimTimerRef.current);
        // .overlay-collapse's 0.3s transition, plus slack
        controlsAnimTimerRef.current = window.setTimeout(() => setControlsAnimating(false), 380);
    }, []);

    useEffect(() => () => {
        if (controlsAnimTimerRef.current != null) window.clearTimeout(controlsAnimTimerRef.current);
    }, []);

    // Analysis results and per-sample data are reset when the dataset or sample changes.
    useEffect(() => {
        setShowAnalysisResult(false);
        setBeadEnrichmentData({});
        setHasAnalysis(false);
        setSignificantCombinations([]);
        setAvailableKValues([]);
        setExpandedKKeys([]);
        setSelectedCombinationKeys([]);
        setCombinationStructureData({});
        setLoadingCombinationKey(null);
        setExpandedComboKeys([]);
        setSelectedSubtypeKeys(new Set());
        setHoveredRing(null);
        setHoveredBead(null);
        setHighlightedTADByView({});
        setCustomEnhancerBins([]);
        setPendingEnhancerBeadIndex(null);
        setEncodeBins({});
        setComparisonPositions({});
        setShowSampleComparison(false);
        setHicData(null);
    }, [cellLine, chrId, startValue, endValue, sampleId]);

    const reportProgress = useEffectEvent((progress: number, text: string) => {
        if (globalLoading) updateProgress(progress, text);
    });

    const failGlobalLoading = useEffectEvent(() => {
        if (globalLoading) finishLoading();
    });

    /** Sample to show from a session: the requested one, else the one chosen on upload. */
    const resolveSessionSample = useEffectEvent((session: UploadSession): number => {
        if (session.sampleIds.includes(sampleId)) return sampleId;
        const fallback = session.selectedSampleId ?? session.sampleIds[0] ?? sampleId;
        if (fallback !== sampleId) onSampleChange(fallback);
        return fallback;
    });

    useEffect(() => {
        let cancelled = false;
        const loadRankedSamples = async (): Promise<RankedSample[]> => {
            if (!sessionId) {
                const response = await fetch(exampleDataPaths({ cellLine, chrId, startValue, endValue }).rankedSamples);
                if (!response.ok) throw new Error(`Failed to load ranked samples: ${response.status}`);
                return parseRankedSamples(await response.text());
            }
            const session = await getUploadSession(sessionId);
            if (!session) return [];
            if (!session.distanceMatrixBlob) {
                return [...session.sampleIds].sort((a, b) => a - b).map((id) => ({ sampleId: id, pearson: null }));
            }
            reportProgress(80, "Computing sample ranking...");
            const ranking = await apiClient.getSampleCorrelationRanking({
                cell_line: cellLine,
                chrId,
                start_value: startValue,
                end_value: endValue,
                sample_ids: session.sampleIds,
                distanceMatrixBlob: session.distanceMatrixBlob,
            });
            return ranking.ranked_samples.map((item) => ({ sampleId: item.sample_id, pearson: item.pearson }));
        };
        const load = async () => {
            setRankedSamplesLoading(true);
            const samples = await loadRankedSamples().catch((err) => {
                console.error("Failed to load ranked sample list:", err);
                return [];
            });
            if (cancelled) return;
            setRankedSamples(samples);
            setRankedSamplesLoading(false);
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [sessionId, cellLine, chrId, startValue, endValue]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            try {
                let content: DatasetContent;
                let loadedSampleId = sampleId;
                if (sessionId) {
                    reportProgress(72, "Loading from upload session...");
                    const session = await getUploadSession(sessionId);
                    if (!session) throw new Error("Upload session not found. Please upload again.");
                    loadedSampleId = resolveSessionSample(session);
                    content = sessionContent(session, loadedSampleId);
                    reportProgress(85, "Building 3D chromosome structure...");
                } else {
                    reportProgress(72, "Processing 3D structure data...");
                    content = await fetchExampleContent(
                        { cellLine, chrId, startValue, endValue, sampleId },
                        (progress, text) => reportProgress(progress, text),
                    );
                }
                if (content.positions.length === 0) throw new Error(`No data found for sampleId: ${loadedSampleId}`);
                if (cancelled) return;
                setBeadPositions(content.positions);
                setTrackSet(content.trackSet);
                setHicData(content.hicData);
                setUploadChromHMMCsv(content.chromHMMCsv);
                setUploadDistanceMatrixBlob(content.distanceMatrix);
                setRegulationThreshold(content.regulationThreshold);
                setError(null);
            } catch (err) {
                if (cancelled) return;
                console.error("Error loading chromosome data:", err);
                setError(err instanceof Error ? err.message : "Failed to load data");
                failGlobalLoading();
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [sessionId, cellLine, chrId, startValue, endValue, sampleId]);

    useEffect(() => {
        if (sessionId) return;
        let cancelled = false;
        const load = async () => {
            try {
                const response = await fetch(exampleDataPaths({ cellLine, chrId, startValue, endValue }).chromHMM);
                if (!response.ok) throw new Error(`Failed to load CSV: ${response.status}`);
                const csv = await response.text();
                if (!cancelled) setExampleChromHMMCsv(csv);
            } catch (err) {
                console.error("Error loading ChromHMM data:", err);
                if (!cancelled) setExampleChromHMMCsv(null);
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [sessionId, cellLine, chrId, startValue, endValue]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setGenesLoading(true);
            try {
                const text = await (await fetch(GENE_LIST_PATH)).text();
                if (!cancelled) setGenes(parseGenes(text, chrId, startValue, endValue));
            } catch (err) {
                console.error("Error loading genes:", err);
                if (!cancelled) setGenes([]);
            } finally {
                if (!cancelled) setGenesLoading(false);
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [chrId, startValue, endValue]);

    // Before the dataset loads, an example shows its bundled track names
    const initialTrackNames = useMemo(
        () => (trackSet ? Object.keys(trackSet.tracks) : sessionId ? [] : EXAMPLE_TRACK_NAMES),
        [trackSet, sessionId]
    );
    const addedTracks = useMemo<AddedTrack[]>(
        () => [
            ...initialTrackNames.map((name, index): AddedTrack => ({ type: "initial", id: `initial-${index}`, name })),
            ...encodeTracks,
        ],
        [initialTrackNames, encodeTracks]
    );
    // Track order of every bead's trackValues
    const allTrackNames = useMemo(() => [...initialTrackNames, ...encodeTracks.map((track) => track.id)], [initialTrackNames, encodeTracks]);
    // Every track by name: the dataset's own and the imported ENCODE ones
    const allTrackBins = useMemo(() => ({ ...trackSet?.tracks, ...encodeBins }), [trackSet, encodeBins]);
    const normalizedTracks = useMemo(
        () => Object.fromEntries(Object.entries(allTrackBins).map(([name, bins]) => [name, bins.normalized])),
        [allTrackBins]
    );
    const beads = useMemo(
        () => (trackSet ? matchBeadsToTracks(beadPositions, normalizedTracks, allTrackNames) : []),
        [trackSet, beadPositions, normalizedTracks, allTrackNames]
    );

    const enabledTrackIndices = useMemo(
        () => addedTracks.flatMap((track, index) => (disabledTrackIds.has(track.id) ? [] : [index])),
        [addedTracks, disabledTrackIds]
    );

    // With tracks in the MUST/NOT boxes, the pipeline shows their formula score instead of the tracks.
    const formulaResult = useMemo(() => {
        if (beads.length === 0 || (trackIdsInMustBox.length === 0 && trackIdsInNotBox.length === 0)) return null;
        const rawTracks = Object.fromEntries(Object.entries(allTrackBins).map(([name, bins]) => [name, bins.raw]));
        const labels: Record<string, string> = {};
        const keysIn = (boxIds: string[]) => {
            const keys: string[] = [];
            for (const boxId of boxIds) {
                const track = addedTracks.find((t) => t.id === boxId);
                if (!track) continue;
                const key = track.type === "initial" ? track.name : track.id;
                if (!rawTracks[key]?.length) continue;
                keys.push(key);
                labels[key] = track.type === "initial" ? track.name : track.Target ?? key;
            }
            return keys;
        };
        const must = keysIn(trackIdsInMustBox);
        const not = keysIn(trackIdsInNotBox);
        if (must.length === 0 && not.length === 0) return null;
        const { score, excluded } = computeFormulaScore(rawTracks, must, not);
        return {
            score: score && score.length === beads.length ? score : null,
            excluded: excluded.map((key) => labels[key] ?? key),
        };
    }, [trackIdsInMustBox, trackIdsInNotBox, addedTracks, beads, allTrackBins]);

    const formulaScore = formulaResult?.score ?? null;
    const isFormulaMode = formulaScore != null;
    // Shared by the main view and the comparison samples: the score is per bin, so it holds for every
    // structure of the region. Gamma sharpens the contrast so high values stand out.
    const toPipelineBeads = useCallback(
        (source: BeadData[]) => applyGamma(
            formulaScore ? source.map((bead, i) => ({ ...bead, trackValues: [formulaScore[i]] })) : source,
            gammaValue,
        ),
        [formulaScore, gammaValue]
    );
    const pipelineBeads = useMemo(() => toPipelineBeads(beads), [toPipelineBeads, beads]);
    const pipelineEnabledTrackIndices = isFormulaMode ? FORMULA_TRACK_INDICES : enabledTrackIndices;
    const pipelineTrackColorOverride = isFormulaMode ? FORMULA_TRACK_COLOR : undefined;

    const excludedFormulaTracks = formulaResult?.excluded.join(", ") ?? "";
    useEffect(() => {
        if (!excludedFormulaTracks) return;
        message.warning(
            `${excludedFormulaTracks}: constant over this region, so it cannot show where the signal is enriched or depleted and is left out of the composition.`,
            8,
        );
    }, [excludedFormulaTracks]);

    // Bins of each ENCODE track, read by the backend from the remote bigWig
    useEffect(() => {
        if (encodeTracks.length === 0 || !trackSet) return;
        for (const track of encodeTracks) {
            const url = encodeTrackUrl(track);
            if (!url) {
                message.warning(`No track URL found for ${track.Target || track.id}`);
                continue;
            }
            setEncodeTracksLoading((prev) => new Set(prev).add(track.id));
            apiClient
                .processRemoteTrack({
                    url,
                    chrId,
                    start_value: startValue,
                    end_value: endValue,
                    track_name: track.id,
                    resolution: trackSet.binSize,
                })
                .then((result) => {
                    const bins = result.tracks[track.id];
                    if (bins) setEncodeBins((prev) => ({ ...prev, [track.id]: bins }));
                })
                .catch((err) => {
                    console.error(`Failed to process track ${track.id}:`, err);
                    message.error(`Failed to load track ${track.Target || track.id}: ${err instanceof Error ? err.message : "Unknown error"}`);
                })
                .finally(() => {
                    setEncodeTracksLoading((prev) => {
                        const next = new Set(prev);
                        next.delete(track.id);
                        return next;
                    });
                });
        }
    }, [encodeTracks, chrId, startValue, endValue, trackSet]);

    // The global loading overlay lifts once the structure has rendered and the ranking is ready.
    useEffect(() => {
        if (beads.length > 0 && globalLoading && !rankedSamplesLoading) {
            updateProgress(92, "Rendering 3D visualization...");
            requestAnimationFrame(() => requestAnimationFrame(() => finishLoading()));
        }
    }, [beads, globalLoading, rankedSamplesLoading, updateProgress, finishLoading]);

    const selectedGeneInfo = useMemo(() => genes.find((gene) => gene.symbol === selectedGene), [genes, selectedGene]);
    // The promoter is the TSS bead whatever the display mode: the gene's start on the plus strand,
    // its end on the minus strand.
    const tssBead = selectedGeneInfo
        ? Math.floor(Math.max((selectedGeneInfo.orientation === "minus" ? selectedGeneInfo.end : selectedGeneInfo.start) - startValue, 0) / binSize)
        : null;
    const tssPosition = tssBead !== null && tssBead < beads.length ? tssBead : null;

    const genePositions = useMemo(() => {
        if (!selectedGeneInfo) return [];
        if (tssMode) return tssPosition !== null ? [tssPosition] : [];
        const first = Math.floor(Math.max(selectedGeneInfo.start - startValue, 0) / binSize);
        const last = Math.floor(Math.max(selectedGeneInfo.end - startValue, 0) / binSize);
        const positions: number[] = [];
        for (let i = first; i <= Math.min(last, beads.length - 1); i++) positions.push(i);
        return positions;
    }, [selectedGeneInfo, tssMode, tssPosition, startValue, binSize, beads.length]);

    const chromHMMData = useMemo(() => (chromHMMCsv ? parseChromHMMBins(chromHMMCsv) : []), [chromHMMCsv]);
    const chromHMMOptions = useMemo(
        () => [...new Set(chromHMMData.map((bin) => bin.state))].sort().map((state) => ({ label: state, value: state })),
        [chromHMMData]
    );
    const chromHMMBeadIndices = useMemo(
        () => (selectedChromHMMState
            ? [...new Set(chromHMMData.filter((bin) => bin.state === selectedChromHMMState).map((bin) => bin.beadIndex))]
            : []),
        [selectedChromHMMState, chromHMMData]
    );

    const enhancerBinsDensity = useMemo(
        () => chromHMMData
            .filter((bin) => bin.state === "Enh")
            .map((bin) => ({ start: bin.binStart, end: bin.binEnd, center: bin.center, length: bin.length })),
        [chromHMMData]
    );
    const allEnhancerBins = useMemo(() => mergeEnhancerBins(enhancerBinsDensity, customEnhancerBins), [enhancerBinsDensity, customEnhancerBins]);
    const customEnhancerBinKeys = useMemo(() => new Set(customEnhancerBins.map((bin) => `${bin.start}:${bin.end}`)), [customEnhancerBins]);
    // A bin overlapping the TSS bead is the promoter itself, not a candidate enhancer
    const filteredEnhancerBins = useMemo(() => {
        const tssStart = tssPosition === null ? null : startValue + tssPosition * binSize;
        return allEnhancerBins
            .map((bin, originalIndex) => ({ bin, originalIndex }))
            .filter(({ bin }) => tssStart === null || !(tssStart < bin.end && tssStart + binSize > bin.start));
    }, [allEnhancerBins, tssPosition, startValue, binSize]);
    const enhancerBeadIndices = useMemo(() => {
        const indices: number[] = [];
        for (const binIndex of selectedEnhancerBins) {
            const bin = allEnhancerBins[binIndex];
            if (!bin) continue;
            for (let beadIndex = 0; beadIndex < beads.length; beadIndex++) {
                const genomicStart = startValue + beadIndex * binSize;
                if (genomicStart < bin.end && genomicStart + binSize > bin.start) indices.push(beadIndex);
            }
        }
        return indices;
    }, [selectedEnhancerBins, allEnhancerBins, beads.length, startValue, binSize]);

    const handleEnhancerAnalysis = async () => {
        if (!selectedEnhancerBins.length || tssPosition === null) {
            message.warning("Please select enhancer bins and a gene first");
            return;
        }
        setEnhancerAnalysisLoading(true);
        try {
            const response = await apiClient.enhancerPromoterAnalysis({
                cell_line: cellLine,
                chrId,
                start_value: startValue,
                end_value: endValue,
                enhancer_indices: selectedEnhancerBins,
                promoter_bead_indices: [tssPosition],
                resolution: binSize,
                regulation_threshold: regulationThreshold,
                enhancer_bins: allEnhancerBins,
                distanceMatrixBlob: uploadDistanceMatrixBlob,
            });

            const chainBound = response.beads.filter((bead) => bead.chain_bound);
            if (chainBound.length) {
                message.info(
                    `Bead ${chainBound.map((bead) => bead.bead_id).join(", ")}: within the distance threshold of the promoter in every structure because of chain connectivity, so left out of the combinations.`,
                    8,
                );
            }
            // Each tested bead gets the combination size it is most enriched at, if enough structures support one
            setBeadEnrichmentData(Object.fromEntries(response.beads.flatMap((bead) =>
                !bead.chain_bound && !bead.low_support && bead.k_star != null ? [[bead.bead_id, bead.k_star]] : []
            )));

            const combos = response.significant_combinations;
            const kValues = [...new Set(combos.map((combo) => combo.k))].sort((a, b) => a - b);
            const maxK = kValues.at(-1);
            setSignificantCombinations(combos);
            setAvailableKValues(kValues);
            setCombinationStructureData({});
            setLoadingCombinationKey(null);
            setExpandedComboKeys([]);
            setSelectedSubtypeKeys(new Set());
            // Only the largest combinations start expanded and shown
            setExpandedKKeys(maxK === undefined ? [] : [`k-${maxK}`]);
            setSelectedCombinationKeys(combos.flatMap((combo, idx) => (combo.k === maxK ? [`combo-${idx}`] : [])));
            setHasAnalysis(true);
            setShowAnalysisResult(true);
            message.success("Enhancer analysis completed");
        } catch (error) {
            console.error("Error performing enhancer analysis:", error);
            message.error("Failed to perform enhancer analysis");
        } finally {
            setEnhancerAnalysisLoading(false);
        }
    };

    // A click toggles the bead's selection and offers to add it as an enhancer bin.
    const handleBeadClick = useCallback((beadIndex: number) => {
        const next = selectedBeadIndex === beadIndex ? null : beadIndex;
        setSelectedBeadIndex(next);
        setPendingEnhancerBeadIndex(next);
    }, [selectedBeadIndex]);

    const handleAddEnhancerConfirm = useCallback(() => {
        if (pendingEnhancerBeadIndex === null) return;
        const start = startValue + pendingEnhancerBeadIndex * binSize;
        const end = start + binSize;
        const isThisBin = (bin: EnhancerBin) => bin.start === start && bin.end === end;
        const existingIndex = allEnhancerBins.findIndex(isThisBin);

        if (existingIndex >= 0) {
            message.info("Already in Enhancer Bins, selected");
            setSelectedEnhancerBins((prev) => (prev.includes(existingIndex) ? prev : [...prev, existingIndex]));
        } else {
            const newBin: EnhancerBin = { start, end, center: Math.floor((start + end) / 2), length: binSize };
            const nextBins = mergeEnhancerBins(enhancerBinsDensity, [...customEnhancerBins, newBin]);
            // Selected indices follow their bins through the re-sorted list
            setSelectedEnhancerBins((prev) => {
                const remapped = prev.flatMap((oldIndex) => {
                    const bin = allEnhancerBins[oldIndex];
                    const newIndex = bin ? nextBins.findIndex((b) => b.start === bin.start && b.end === bin.end) : -1;
                    return newIndex >= 0 ? [newIndex] : [];
                });
                const newIndex = nextBins.findIndex(isThisBin);
                return newIndex >= 0 && !remapped.includes(newIndex) ? [...remapped, newIndex] : remapped;
            });
            setCustomEnhancerBins((prev) => [...prev, newBin]);
            message.success(`Enhancer bin added: ${start.toLocaleString()} - ${end.toLocaleString()}, selected`);
        }
        setPendingEnhancerBeadIndex(null);
    }, [pendingEnhancerBeadIndex, startValue, binSize, allEnhancerBins, enhancerBinsDensity, customEnhancerBins]);

    // Cancel undoes the click entirely, selection included.
    const handleAddEnhancerCancel = useCallback(() => {
        setPendingEnhancerBeadIndex(null);
        setSelectedBeadIndex(null);
    }, []);

    const handleTADClick = useCallback((viewKey: string, tad: TadRange | null) => {
        setHighlightedTADByView((prev) => {
            const next = { ...prev };
            if (tad) next[viewKey] = tad;
            else delete next[viewKey];
            return next;
        });
    }, []);

    const comparisonSlots = useMemo(() => [...selectedSubtypeKeys].flatMap((key) => {
        const resolved = resolveCombinationSampleKey(key, combinationStructureData);
        if (!resolved) return [];
        const combo = significantCombinations[resolved.comboIdx];
        return [{
            key,
            ...resolved,
            combo,
            // Each sample shows only its own combination's ring and enhancer beads
            ringKeys: [`combo-${resolved.comboIdx}`],
            enhancerBeads: combo ? enhancerBeadIndices.filter((index) => combo.bead_ids.includes(index)) : [],
        }];
    }), [selectedSubtypeKeys, combinationStructureData, significantCombinations, enhancerBeadIndices]);

    const comparisonBeads = useMemo(() => {
        const result: Record<string, BeadData[]> = {};
        for (const [key, positions] of Object.entries(comparisonPositions)) {
            result[key] = toPipelineBeads(matchBeadsToTracks(positions, normalizedTracks, allTrackNames));
        }
        return result;
    }, [comparisonPositions, normalizedTracks, allTrackNames, toPipelineBeads]);

    const clearSampleLoading = useCallback((keys: string[]) => {
        setLoadingSamples((prev) => {
            const next = new Set(prev);
            keys.forEach((key) => next.delete(key));
            return next;
        });
    }, []);

    // Structures of the selected comparison samples. A slot's loading flag clears on its first painted
    // frame (see FirstFrameNotifier), not when the data arrives.
    useEffect(() => {
        if (!showSampleComparison) return;
        const pending = comparisonSlots.filter((slot) => !(slot.key in comparisonPositions));
        if (pending.length === 0) return;
        let cancelled = false;
        const load = async () => {
            setLoadingSamples((prev) => new Set([...prev, ...pending.map((slot) => slot.key)]));
            try {
                const text = await positionCsvText(sessionId, { cellLine, chrId, startValue, endValue });
                const positions = parseBeadPositions(text, pending.map((slot) => slot.sampleId));
                if (cancelled) return;
                const loaded: Record<string, Vec3[]> = {};
                const failed: string[] = [];
                for (const slot of pending) {
                    const slotPositions = positions.get(slot.sampleId);
                    if (slotPositions?.length) {
                        loaded[slot.key] = slotPositions;
                    } else {
                        failed.push(slot.key);
                        message.error(`Failed to load sample ${slot.sampleId}`);
                    }
                }
                setComparisonPositions((prev) => ({ ...prev, ...loaded }));
                clearSampleLoading(failed);
            } catch (err) {
                if (cancelled) return;
                console.error("Error loading comparison samples:", err);
                message.error(err instanceof Error ? err.message : "Failed to load samples");
                clearSampleLoading(pending.map((slot) => slot.key));
            }
        };
        load();
        return () => {
            cancelled = true;
        };
    }, [showSampleComparison, comparisonSlots, comparisonPositions, sessionId, cellLine, chrId, startValue, endValue, clearSampleLoading]);

    // Drawer resizing writes the --comparison-width CSS variable straight to the DOM, at most once per
    // frame: a setState per pointer move would re-render this panel and every scene in it.
    const applyComparisonWidth = useCallback(() => {
        comparisonResizeRafRef.current = null;
        comparisonDrawerRef.current?.style.setProperty("--comparison-width", `${comparisonWidthPctRef.current}%`);
    }, []);

    // Callback ref, so a remounted drawer keeps the width it was dragged to
    const attachComparisonDrawer = useCallback((node: HTMLDivElement | null) => {
        comparisonDrawerRef.current = node;
        node?.style.setProperty("--comparison-width", `${comparisonWidthPctRef.current}%`);
    }, []);

    // Starting a drag costs no render either: the active style is a class and the cursor goes on
    // <body>. Pointer capture keeps the moves on the handle while the cursor crosses the canvases.
    const handleComparisonResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        isDraggingComparisonRef.current = true;
        e.currentTarget.classList.add("is-resizing");
        bodyStyleBeforeResizeRef.current = {
            cursor: document.body.style.cursor,
            userSelect: document.body.style.userSelect,
        };
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
    }, []);

    const handleComparisonResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (!isDraggingComparisonRef.current) return;
        const rect = viewerContainerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0) return;
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        comparisonWidthPctRef.current = Math.min(COMPARISON_MAX_WIDTH_PCT, Math.max(COMPARISON_MIN_WIDTH_PCT, pct));
        if (comparisonResizeRafRef.current == null) {
            comparisonResizeRafRef.current = requestAnimationFrame(applyComparisonWidth);
        }
    }, [applyComparisonWidth]);

    const restoreBodyAfterResize = useCallback(() => {
        const prev = bodyStyleBeforeResizeRef.current;
        if (!prev) return;
        bodyStyleBeforeResizeRef.current = null;
        document.body.style.cursor = prev.cursor;
        document.body.style.userSelect = prev.userSelect;
    }, []);

    const handleComparisonResizeEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
        isDraggingComparisonRef.current = false;
        e.currentTarget.classList.remove("is-resizing");
        if (comparisonResizeRafRef.current != null) {
            cancelAnimationFrame(comparisonResizeRafRef.current);
            comparisonResizeRafRef.current = null;
        }
        applyComparisonWidth();
        restoreBodyAfterResize();
    }, [applyComparisonWidth, restoreBodyAfterResize]);

    // Unmounting mid-drag would otherwise leave the resize cursor on <body>
    useEffect(() => () => {
        if (comparisonResizeRafRef.current != null) cancelAnimationFrame(comparisonResizeRafRef.current);
        restoreBodyAfterResize();
    }, [restoreBodyAfterResize]);

    const markComboJustLoaded = useCallback((comboKey: string) => {
        setJustLoadedComboKeys((prev) => new Set(prev).add(comboKey));
        window.setTimeout(() => {
            setJustLoadedComboKeys((prev) => {
                const next = new Set(prev);
                next.delete(comboKey);
                return next;
            });
        }, 700);
    }, []);

    const loadCombinationStructure = useCallback(async (comboKey: string, beadIds: number[]) => {
        if (tssPosition === null) return;
        setLoadingCombinationKey(comboKey);
        try {
            const response = await apiClient.combinationStructureAnalysis({
                cell_line: cellLine,
                chrId,
                start_value: startValue,
                end_value: endValue,
                bead_ids: beadIds,
                promoter_bead_indices: [tssPosition],
                enhancer_indices: selectedEnhancerBins,
                enhancer_bins: allEnhancerBins,
                resolution: binSize,
                regulation_threshold: regulationThreshold,
                distanceMatrixBlob: uploadDistanceMatrixBlob,
            });
            setCombinationStructureData((prev) => ({ ...prev, [comboKey]: response }));
            markComboJustLoaded(comboKey);
        } catch (error) {
            console.error("Combination structure analysis failed:", error);
            message.error("Failed to load structure analysis");
            setCombinationStructureData((prev) => ({ ...prev, [comboKey]: null }));
        } finally {
            setLoadingCombinationKey(null);
        }
    }, [cellLine, chrId, startValue, endValue, tssPosition, selectedEnhancerBins, allEnhancerBins, binSize, regulationThreshold, uploadDistanceMatrixBlob, markComboJustLoaded]);

    const toggleSubtypeSelection = useCallback((subtypeKey: string) => {
        if (!selectedSubtypeKeys.has(subtypeKey) && selectedSubtypeKeys.size >= MAX_COMPARISON_SAMPLES) {
            message.warning(`Maximum ${MAX_COMPARISON_SAMPLES} samples can be selected at once`);
            return;
        }
        setSelectedSubtypeKeys((prev) => {
            const next = new Set(prev);
            if (next.has(subtypeKey)) next.delete(subtypeKey);
            else next.add(subtypeKey);
            return next;
        });
    }, [selectedSubtypeKeys]);

    const getColumnSearchProps = (dataIndex: EncodeColumn): TableColumnType<EncodeTrack> => ({
        filterDropdown: ({ setSelectedKeys, selectedKeys, confirm, clearFilters, close }) => (
            <div style={{ padding: 8 }} onKeyDown={(e) => e.stopPropagation()}>
                <Input
                    ref={searchInput}
                    placeholder={`Search ${dataIndex}`}
                    value={selectedKeys[0]?.toString()}
                    onChange={(e) => setSelectedKeys(e.target.value ? [e.target.value] : [])}
                    onPressEnter={() => {
                        confirm();
                        setSearchedColumn(dataIndex);
                    }}
                    style={{ marginBottom: 8, display: "block" }}
                />
                <Space>
                    <Button
                        type="primary"
                        variant="outlined"
                        onClick={() => {
                            confirm();
                            setSearchedColumn(dataIndex);
                        }}
                        icon={<SearchOutlined />}
                        size="small"
                        style={{ width: 90 }}
                    >
                        Search
                    </Button>
                    <Button
                        onClick={() => {
                            clearFilters?.();
                            setSearchedColumn("");
                            setTableKey((prev) => prev + 1);
                        }}
                        size="small"
                        style={{ width: 90 }}
                    >
                        Reset
                    </Button>
                    <Button type="link" size="small" onClick={close}>
                        close
                    </Button>
                </Space>
            </div>
        ),
        filterIcon: (filtered: boolean) => <SearchOutlined style={{ margin: 0, color: filtered ? "#00d9ff" : undefined }} />,
        onFilter: (value, record) => (record[dataIndex] ?? "").toLowerCase().includes(String(value).toLowerCase()),
        filterDropdownProps: {
            onOpenChange(open) {
                if (open) setTimeout(() => searchInput.current?.select(), 100);
            },
        },
        render: (text: string) =>
            searchedColumn === dataIndex ? <span style={{ backgroundColor: "#ffc069", padding: 0 }}>{text}</span> : text,
    });

    const trackTableColumns = ENCODE_COLUMNS.map((column): TableColumnType<EncodeTrack> => ({
        title: column,
        dataIndex: column,
        key: column,
        width: 150,
        sorter: (a, b) => (a[column] ?? "").localeCompare(b[column] ?? ""),
        sortDirections: ["ascend", "descend"],
        ...getColumnSearchProps(column),
    }));

    // Rows are keyed by Accession, so imported tracks show ticked (and locked) whenever the table is
    // reopened; selectedTrackData holds only the new picks.
    const importedAccessions = new Set(encodeTracks.map((track) => track.Accession));
    const rowSelection = {
        selectedRowKeys: [...importedAccessions, ...selectedTrackData.map((track) => track.Accession)],
        onChange: (_keys: React.Key[], rows: EncodeTrack[]) => {
            setSelectedTrackData(rows.filter((row) => row && !importedAccessions.has(row.Accession)));
        },
        getCheckboxProps: (row: EncodeTrack) => ({ disabled: importedAccessions.has(row.Accession) }),
        preserveSelectedRowKeys: true,
        fixed: "left" as const,
    };

    const openEncodeTable = ({ key }: { key: string }) => {
        const table = ENCODE_TABLES.find((t) => t.key === key);
        if (!table) return;
        setTrackDataSource([]);
        setTrackTableModalVisible(true);
        fetch(table.url)
            .then((response) => {
                if (!response.ok) throw new Error("Network response was not ok");
                return response.text();
            })
            .then((text) => setTrackDataSource(parseEncodeTable(text)))
            .catch((err) => {
                console.error("Error fetching data:", err);
                message.error("Failed to fetch track data");
                setTrackTableModalVisible(false);
            });
    };

    const closeTrackTableModal = () => {
        setTrackTableModalVisible(false);
        setSelectedTrackData([]);
        setSearchedColumn("");
        setTableKey((prev) => prev + 1);
    };

    const confirmTrackSelection = () => {
        if (selectedTrackData.length > 0) {
            setEncodeTracks((prev) => [
                ...prev,
                ...selectedTrackData.map((track): EncodeAddedTrack => ({ ...track, type: "encode", id: track.Accession })),
            ]);
            message.success(`${selectedTrackData.length} track(s) added`);
        }
        closeTrackTableModal();
    };

    const setBox = (box: FormulaBox, update: (ids: string[]) => string[]) => {
        if (box === "must") setTrackIdsInMustBox(update);
        else setTrackIdsInNotBox(update);
    };

    const removeFromBox = (box: FormulaBox, trackId: string) => setBox(box, (ids) => ids.filter((id) => id !== trackId));

    const removeFromBoxes = (trackId: string) => {
        removeFromBox("must", trackId);
        removeFromBox("not", trackId);
    };

    const removeTrack = (trackId: string) => {
        setEncodeTracks((prev) => prev.filter((track) => track.id !== trackId));
        removeFromBoxes(trackId);
        message.info("Track removed");
    };

    const toggleTrackVisibility = (trackId: string) => {
        const hide = !disabledTrackIds.has(trackId);
        setDisabledTrackIds((prev) => {
            const next = new Set(prev);
            if (hide) next.add(trackId);
            else next.delete(trackId);
            return next;
        });
        if (hide) removeFromBoxes(trackId);
    };

    const handleBoxDrop = (box: FormulaBox) => (e: React.DragEvent) => {
        e.preventDefault();
        const trackId = e.dataTransfer.getData("trackId");
        const fromBox = e.dataTransfer.getData("fromBox");
        if (!trackId || disabledTrackIds.has(trackId) || fromBox === box) return;
        if (fromBox === "must" || fromBox === "not") {
            removeFromBox(fromBox, trackId);
        } else if (trackIdsInMustBox.includes(trackId) || trackIdsInNotBox.includes(trackId)) {
            return;
        }
        setBox(box, (ids) => [...ids, trackId]);
    };

    // Dropping a box tag back on the track list takes it out of its box
    const handleListDrop = (e: React.DragEvent) => {
        e.preventDefault();
        const trackId = e.dataTransfer.getData("trackId");
        const fromBox = e.dataTransfer.getData("fromBox");
        if (trackId && (fromBox === "must" || fromBox === "not")) removeFromBox(fromBox, trackId);
    };

    const allFormulas = useMemo(() => [...PRESET_FORMULAS, ...customFormulas], [customFormulas]);
    const presetTrackIds = useCallback(
        (names: string[]) => names.map((name) => findTrackIdByName(addedTracks, name)).filter((id): id is string => id !== null),
        [addedTracks]
    );
    // The selected formula, while the boxes still hold exactly its tracks
    const activePreset = useMemo(() => {
        const preset = allFormulas.find((formula) => formula.key === selectedPreset);
        if (!preset) return null;
        const matches = (names: string[], box: string[]) => {
            const ids = presetTrackIds(names);
            return ids.length === box.length && ids.every((id) => box.includes(id));
        };
        return matches(preset.must, trackIdsInMustBox) && matches(preset.not, trackIdsInNotBox) ? preset.key : null;
    }, [allFormulas, selectedPreset, presetTrackIds, trackIdsInMustBox, trackIdsInNotBox]);

    const clearFormula = () => {
        setSelectedPreset(null);
        setTrackIdsInMustBox([]);
        setTrackIdsInNotBox([]);
    };

    const applyFormula = (key: string) => {
        const preset = allFormulas.find((formula) => formula.key === key);
        if (!preset) return;
        setTrackIdsInMustBox(presetTrackIds(preset.must));
        setTrackIdsInNotBox(presetTrackIds(preset.not));
        setSelectedPreset(key);
    };

    const addCustomFormula = () => {
        const name = addFormulaName.trim();
        if (!name) return;
        const namesIn = (ids: string[]) => ids.flatMap((id) => {
            const track = addedTracks.find((t) => t.id === id);
            return track ? [formulaTrackName(track)] : [];
        });
        const mustNames = namesIn(trackIdsInMustBox);
        const notNames = namesIn(trackIdsInNotBox);
        let formula = mustNames.join(" ∩ ");
        if (notNames.length > 0) formula += (formula ? " \\ " : "") + notNames.join(" \\ ");
        const key = `custom_${Date.now()}`;
        setCustomFormulas((prev) => [...prev, { key, label: name, formula, must: mustNames, not: notNames }]);
        setSelectedPreset(key);
        setShowAddFormulaModal(false);
    };

    const rankedSampleOptions = useMemo(
        () => rankedSamples.map((entry) => {
            const pearson = entry.pearson == null ? "N/A" : `${(entry.pearson * 100).toFixed(2)}%`;
            return {
                value: entry.sampleId,
                title: `Sample ${entry.sampleId} ${pearson}`,
                label: (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", width: "100%" }}>
                        <span style={{ color: "rgba(255,255,255,0.9)" }}>Sample {entry.sampleId}</span>
                        <span style={{ color: "rgba(148, 163, 184, 0.95)", fontVariantNumeric: "tabular-nums" }}>{pearson}</span>
                    </div>
                ),
            };
        }),
        [rankedSamples]
    );

    const geneOptions = useMemo(
        () => genes.map((gene) => ({ label: gene.symbol, value: gene.symbol, start: gene.start, end: gene.end })),
        [genes]
    );

    // Memoized: the tree re-renders every node it is handed, and this panel re-renders on every hover.
    const combinationTreeData = useMemo<TreeDataNode[]>(() => {
        const groupedByK: Record<number, Array<{ combo: SignificantCombination; originalIdx: number }>> = {};
        significantCombinations.forEach((combo, originalIdx) => {
            (groupedByK[combo.k] ??= []).push({ combo, originalIdx });
        });

        return availableKValues.map((k): TreeDataNode => {
            const combos = (groupedByK[k] ?? []).sort((a, b) => b.combo.global_percentage - a.combo.global_percentage);
            return {
                title: (
                    <span style={{ fontSize: "12px", fontWeight: "bold", color: "#fff" }}>
                        k={k} <span style={{ fontWeight: "normal", color: "rgba(255,255,255,0.65)" }}>({combos.length} combinations)</span>
                    </span>
                ),
                key: `k-${k}`,
                children: combos.map(({ combo, originalIdx }): TreeDataNode => {
                    const comboKey = `combo-${originalIdx}`;
                    const structure = combinationStructureData[comboKey];
                    let children: TreeDataNode[] = [];
                    if (loadingCombinationKey === comboKey) {
                        children = [{
                            key: `${comboKey}-loading`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.65)", display: "flex", alignItems: "center" }}><Spin size="small" style={{ marginRight: "6px" }} />Loading...</span>,
                            checkable: false,
                        }];
                    } else if (structure && !structure.success) {
                        children = [{
                            key: `${comboKey}-error`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,165,0,0.9)" }}>{structure.message || "No data"}</span>,
                            checkable: false,
                        }];
                    } else if (structure?.success && structure.sample_count === 0) {
                        children = [{
                            key: `${comboKey}-empty`,
                            title: <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.65)" }}>{structure.message || "No samples match this combination"}</span>,
                            checkable: false,
                        }];
                    } else if (structure?.success) {
                        const rows = [
                            ...structure.subtypes.map((subtype, subtypeIdx) => ({
                                key: `${comboKey}-subtype-${subtypeIdx}`,
                                sampleId: subtype.medoid_sample_index,
                                detail: `(${subtype.sample_count} samples, ${((subtype.sample_count / structure.sample_count) * 100).toFixed(2)}%)`,
                                isOutlier: false,
                                stabilityLabel: subtype.stability_label,
                                stability: subtype.stability,
                            })),
                            ...structure.outlier_sample_indices.map((outlierId) => ({
                                key: `${comboKey}-outlier-${outlierId}`,
                                sampleId: outlierId,
                                detail: null,
                                isOutlier: true,
                                stabilityLabel: undefined,
                                stability: undefined,
                            })),
                        ];
                        const justLoaded = justLoadedComboKeys.has(comboKey);
                        children = rows.map((row, rowIdx): TreeDataNode => ({
                            key: row.key,
                            className: justLoaded ? "subtype-selectable-node subtype-node-enter" : "subtype-selectable-node",
                            // Rows cascade in one after another
                            style: justLoaded ? { animationDelay: `${Math.min(rowIdx, 8) * 35}ms` } : undefined,
                            checkable: false,
                            title: (
                                <span
                                    className="subtype-row-wrapper"
                                    style={{ fontSize: "11px", color: "rgba(255,255,255,0.85)", display: "table", tableLayout: "fixed", width: "100%", cursor: "pointer" }}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        toggleSubtypeSelection(row.key);
                                    }}
                                >
                                    <span style={{ display: "table-cell", verticalAlign: "middle", overflow: "hidden", paddingRight: "8px" }}>
                                        <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                            <FileSearchOutlined style={{ color: "rgba(255,255,255,0.65)", flexShrink: 0 }} />
                                            {row.sampleId}
                                            {row.detail && <span style={{ color: "rgba(255,255,255,0.65)" }}>{row.detail}</span>}
                                            {row.isOutlier && <OutlierTag />}
                                            <StabilityTag label={row.stabilityLabel} score={row.stability} />
                                        </span>
                                    </span>
                                    <span style={{ display: "table-cell", width: "22px", verticalAlign: "middle", textAlign: "right" }}>
                                        {selectedSubtypeKeys.has(row.key) && <CheckOutlined style={{ color: "#00d9ff" }} />}
                                    </span>
                                </span>
                            ),
                        }));
                    }

                    return {
                        title: (
                            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.85)" }}>
                                Beads: [{combo.bead_ids.join(", ")}]
                                <span style={{ marginLeft: "8px", color: "#00d9ff" }}>
                                    {combo.count} ({combo.global_percentage.toFixed(2)}%)
                                </span>
                            </span>
                        ),
                        key: comboKey,
                        isLeaf: false,
                        children: children.length > 0 ? children : undefined,
                        checkable: true,
                    };
                }),
            };
        });
    }, [significantCombinations, availableKValues, combinationStructureData, loadingCombinationKey, selectedSubtypeKeys, justLoadedComboKeys, toggleSubtypeSelection]);

    if (error) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "100vh",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: SCENE_BACKGROUND,
                }}
            >
                <div style={{ color: "#ff4444", fontSize: "18px" }}>Error: {error}</div>
            </div>
        );
    }

    const hasRankedSamples = rankedSamplesLoading || rankedSamples.length > 0;
    const hoveredBeadIndex = hoveredBead?.viewKey === panelViewKey ? hoveredBead.beadIndex : null;
    const chromHMMMissing = Boolean(sessionId && !uploadChromHMMCsv);
    const enhancerBinsDisabled = !selectedGene || allEnhancerBins.length === 0 || distanceMatrixMissing;
    const analyzeDisabled = selectedEnhancerBins.length < 2 || !selectedGene || distanceMatrixMissing;
    const combinationsDisabled = !hasAnalysis || distanceMatrixMissing;

    const deleteCustomFormula = (key: string) => {
        setCustomFormulas((prev) => prev.filter((formula) => formula.key !== key));
        if (activePreset === key) clearFormula();
    };

    const renderTrackTag = (track: AddedTrack, draggable: boolean, box?: FormulaBox) => {
        const isDisabled = disabledTrackIds.has(track.id);
        const isEncodeLoading = track.type === "encode" && encodeTracksLoading.has(track.id);
        const baseColor = trackColor(addedTracks.indexOf(track));
        const closable = box !== undefined || track.type !== "initial";
        const closeIconSize = box ? 8 : 10;
        const canDrag = draggable || box !== undefined;
        const status = `${isDisabled ? "[Hidden] " : ""}${isEncodeLoading ? "[Loading...] " : ""}`;
        const description = track.type === "initial"
            ? `Initial: ${track.name}`
            : `${track.Biosample} - ${track.Target || track.AssayType} (${track.Accession})`;
        const title = box
            ? `Drag to other box or out to remove. ${status}${description}`
            : draggable
                ? `Drag to box below (${status}${description})`
                : `${status}${description} (Click to ${isDisabled ? "show" : "hide"})`;
        const label = track.type === "initial"
            ? track.name
            : `${track.Biosample?.substring(0, 6)}...-${(track.Target || track.AssayType)?.substring(0, 6)}`;

        return (
            <Tag
                key={track.id}
                closable={closable}
                closeIcon={closable ? <CloseOutlined style={{ fontSize: closeIconSize, color: "white" }} /> : undefined}
                styles={closable ? {
                    icon: {
                        fontSize: closeIconSize,
                        lineHeight: "20px",
                        height: "20px",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        verticalAlign: "middle",
                        color: "white",
                    },
                } : undefined}
                onClose={box ? () => removeFromBox(box, track.id) : () => removeTrack(track.id)}
                onClick={box ? undefined : () => toggleTrackVisibility(track.id)}
                draggable={canDrag}
                onDragStart={canDrag ? (e) => {
                    e.dataTransfer.setData("trackId", track.id);
                    e.dataTransfer.setData("fromBox", box ?? "list");
                    e.dataTransfer.effectAllowed = "move";
                } : undefined}
                style={{
                    fontSize: "10px",
                    margin: 0,
                    padding: "0 4px",
                    lineHeight: "20px",
                    display: "inline-flex",
                    alignItems: "center",
                    backgroundColor: isDisabled ? "rgba(100, 100, 100, 0.3)" : hexToRgba(baseColor, 0.7),
                    color: isDisabled ? "rgba(255, 255, 255, 0.4)" : "#fff",
                    borderColor: isDisabled ? "#666" : baseColor,
                    borderWidth: "1px",
                    borderStyle: isDisabled ? "dashed" : "solid",
                    maxWidth: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    flex: "0 1 auto",
                    cursor: canDrag ? "grab" : (box ? "default" : "pointer"),
                    opacity: isDisabled ? 0.6 : 1,
                    transition: "all 0.2s ease",
                }}
                title={title}
            >
                {isEncodeLoading && track.type === "encode" ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", height: "20px" }}>
                        <LoadingOutlined style={{ fontSize: 10, color: "#00d9ff", flexShrink: 0 }} spin />
                        <span style={{ lineHeight: "20px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {track.Target || track.Accession}
                        </span>
                    </span>
                ) : label}
            </Tag>
        );
    };

    return (
        <div ref={viewerContainerRef} style={{ width: "100%", height: "100%", position: "relative", minHeight: 0, overflow: "hidden" }}>
            <div style={{ width: "100%", height: "100%", position: "relative", minHeight: 0 }}>
                {onClose && (
                    <div
                        style={{
                            position: "absolute",
                            top: "8px",
                            right: "8px",
                            zIndex: 1001,
                            cursor: "pointer",
                            color: "rgba(255,255,255,0.8)",
                            fontSize: "18px",
                            width: "20px",
                            height: "20px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            borderRadius: "4px",
                            background: "rgba(30, 41, 59, 0.9)",
                        }}
                        onClick={onClose}
                        onMouseEnter={(e) => {
                            e.currentTarget.style.background = "rgba(100, 116, 139, 0.6)";
                            e.currentTarget.style.color = "#fff";
                        }}
                        onMouseLeave={(e) => {
                            e.currentTarget.style.background = "rgba(30, 41, 59, 0.9)";
                            e.currentTarget.style.color = "rgba(255,255,255,0.8)";
                        }}
                    >
                        <CloseOutlined style={{ fontSize: 10 }} />
                    </div>
                )}
                {loading && isComparisonPanel ? (
                    // The comparison panel mounts its canvas only once loaded, not during the layout animation
                    <LoadingCover label="Loading 3D structure..." style={{ width: "100%", height: "100%" }} />
                ) : (
                    <>
                        {loading && (
                            <LoadingCover label="Loading 3D structure..." style={{ position: "absolute", inset: 0, zIndex: 1000 }} />
                        )}
                        <Canvas
                            camera={{ position: [0, 0, 100], fov: 60, near: 0.1, far: 10000 }}
                            // isolation keeps drei's <Html> labels (portalled here, z-index up to 220)
                            // from painting over the comparison drawer
                            style={{ background: SCENE_BACKGROUND, width: "100%", height: "100%", isolation: "isolate" }}
                            frameloop="demand"
                        >
                            <ChromosomeScene
                                beads={beads}
                                selectedBeadIndex={selectedBeadIndex}
                                onBeadClick={handleBeadClick}
                                onBeadHover={(index) => setHoveredBead(index != null ? { viewKey: panelViewKey, beadIndex: index } : null)}
                                hoveredBeadIndex={hoveredBeadIndex}
                                genePositions={genePositions}
                                enhancerBeadIndices={enhancerBeadIndices}
                                chromHMMBeadIndices={chromHMMBeadIndices}
                                showCombinationRings={showAnalysisResult}
                                beadEnrichmentData={beadEnrichmentData}
                                significantCombinations={significantCombinations}
                                hoveredRingIndex={hoveredRing?.viewKey === panelViewKey ? hoveredRing.index : null}
                                onRingHover={(index) => setHoveredRing(index != null ? { viewKey: panelViewKey, index } : null)}
                                selectedCombinationKeys={selectedCombinationKeys}
                                enabledTrackIndices={pipelineEnabledTrackIndices}
                                pipelineBeads={pipelineBeads}
                                pipelineTrackColorOverride={pipelineTrackColorOverride}
                                pipelineOpacity={pipelineOpacity}
                                pendingEnhancerBeadIndex={pendingEnhancerBeadIndex}
                                onAddEnhancerConfirm={handleAddEnhancerConfirm}
                                onAddEnhancerCancel={handleAddEnhancerCancel}
                                highlightedTADRange={highlightedTADByView[panelViewKey] ?? null}
                                rightInsetPx={VIEWER_RIGHT_COLUMN_INSET_PX}
                            />
                        </Canvas>
                        <BeadDistanceHeatmap
                            beads={beads}
                            hoveredBeadIndex={hoveredBeadIndex}
                            viewKey={panelViewKey}
                            highlightedTAD={highlightedTADByView[panelViewKey]}
                            onTADClick={handleTADClick}
                            hicData={hicData}
                            startValue={startValue}
                            endValue={endValue}
                            binSize={binSize}
                            visible={showHeatmap}
                        />
                    </>
                )}

                {selectedSubtypeKeys.size > 0 && (
                    <div
                        ref={attachComparisonDrawer}
                        className="sample-comparison-drawer"
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            bottom: 0,
                            minWidth: "200px",
                            zIndex: 10,
                            transform: showSampleComparison ? "translateX(0)" : "translateX(-100%)",
                            transition: "transform 0.4s cubic-bezier(0.32, 0.72, 0, 1)",
                            display: "flex",
                            flexDirection: "column",
                            background: SCENE_BACKGROUND,
                            borderRight: "2px solid rgba(100, 116, 139, 0.5)",
                            boxShadow: "4px 0 24px rgba(0,0,0,0.3)",
                        }}
                    >
                        <div style={{
                            padding: "8px",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            borderBottom: "1px solid rgba(100, 116, 139, 0.3)",
                            background: "rgba(30, 41, 59, 0.8)",
                        }}>
                            <span style={{ color: "#fff", fontSize: "12px", fontWeight: "bold" }}>
                                Sample Comparison
                            </span>
                            <Button
                                size="small"
                                onClick={() => setShowSampleComparison(false)}
                                style={{ fontSize: "10px", padding: "0 8px", height: "22px" }}
                            >
                                Close
                            </Button>
                        </div>

                        {comparisonSlots.map((slot, index) => {
                            const slotBeads = comparisonBeads[slot.key];
                            const isLoading = loadingSamples.has(slot.key);
                            const slotHoveredBead = hoveredBead?.viewKey === slot.key ? hoveredBead.beadIndex : null;
                            return (
                                <div
                                    key={slot.key}
                                    style={{
                                        flex: 1,
                                        minHeight: 0,
                                        borderBottom: index < comparisonSlots.length - 1 ? "1px solid rgba(100, 116, 139, 0.3)" : "none",
                                        position: "relative",
                                        background: SCENE_BACKGROUND,
                                        width: "100%",
                                    }}
                                >
                                    <div style={{
                                        position: "absolute",
                                        top: "5px",
                                        left: "5px",
                                        right: "5px",
                                        zIndex: 10,
                                        background: "rgba(30, 41, 59, 0.9)",
                                        padding: "4px 8px",
                                        borderRadius: "4px",
                                        fontSize: "10px",
                                        color: "#fff",
                                        pointerEvents: "none",
                                        display: "flex",
                                        flexDirection: "row",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: "8px",
                                    }}>
                                        <span style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0, whiteSpace: "nowrap" }}>
                                            Sample {slot.sampleId}
                                            {slot.isOutlier && <OutlierTag />}
                                        </span>
                                        {slot.combo && (
                                            <span style={{
                                                color: "rgba(255,255,255,0.65)",
                                                minWidth: 0,
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                whiteSpace: "nowrap",
                                                textAlign: "right",
                                            }}>
                                                k={slot.combo.k} · Beads: [{slot.combo.bead_ids.join(", ")}]
                                            </span>
                                        )}
                                    </div>

                                    {/* Mounted before the data arrives, so WebGL is ready when it does */}
                                    <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}>
                                        <Canvas
                                            camera={{ position: [0, 0, 100], fov: 60, near: 0.1, far: 10000 }}
                                            style={{ width: "100%", height: "100%", background: SCENE_BACKGROUND, isolation: "isolate" }}
                                            resize={COMPARISON_CANVAS_RESIZE}
                                            frameloop="demand"
                                        >
                                            <ChromosomeScene
                                                beads={slotBeads ?? []}
                                                selectedBeadIndex={null}
                                                onBeadClick={NOOP}
                                                onBeadHover={(i) => setHoveredBead(i != null ? { viewKey: slot.key, beadIndex: i } : null)}
                                                hoveredBeadIndex={slotHoveredBead}
                                                genePositions={genePositions}
                                                enhancerBeadIndices={slot.enhancerBeads}
                                                chromHMMBeadIndices={chromHMMBeadIndices}
                                                showCombinationRings={showAnalysisResult}
                                                beadEnrichmentData={beadEnrichmentData}
                                                significantCombinations={significantCombinations}
                                                hoveredRingIndex={hoveredRing?.viewKey === slot.key ? hoveredRing.index : null}
                                                onRingHover={(i) => setHoveredRing(i != null ? { viewKey: slot.key, index: i } : null)}
                                                selectedCombinationKeys={slot.ringKeys}
                                                enabledTrackIndices={pipelineEnabledTrackIndices}
                                                pipelineTrackColorOverride={pipelineTrackColorOverride}
                                                pipelineOpacity={pipelineOpacity}
                                                pendingEnhancerBeadIndex={null}
                                                onAddEnhancerConfirm={NOOP}
                                                onAddEnhancerCancel={NOOP}
                                                highlightedTADRange={highlightedTADByView[slot.key] ?? null}
                                                onFirstPaint={() => clearSampleLoading([slot.key])}
                                            />
                                        </Canvas>
                                        {slotBeads && (
                                            <BeadDistanceHeatmap
                                                beads={slotBeads}
                                                size={100}
                                                hoveredBeadIndex={slotHoveredBead}
                                                viewKey={slot.key}
                                                highlightedTAD={highlightedTADByView[slot.key]}
                                                onTADClick={handleTADClick}
                                                hicData={hicData}
                                                startValue={startValue}
                                                endValue={endValue}
                                                binSize={binSize}
                                                visible={showHeatmap}
                                            />
                                        )}
                                    </div>

                                    {isLoading && (
                                        <LoadingCover compact label="Loading..." style={{ position: "absolute", inset: 0, zIndex: 5 }} />
                                    )}
                                    {!isLoading && !slotBeads?.length && (
                                        <div style={{
                                            position: "absolute",
                                            inset: 0,
                                            zIndex: 5,
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            background: SCENE_BACKGROUND,
                                        }}>
                                            <span style={{ fontSize: "10px", color: "rgba(255,255,255,0.5)" }}>No data</span>
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {/* Mounted only while open: the closed drawer sits off-screen, and its edge would
                            otherwise leave a grab strip on the main view */}
                        {showSampleComparison && (
                            <div
                                className="comparison-resize-handle"
                                onPointerDown={handleComparisonResizeStart}
                                onPointerMove={handleComparisonResizeMove}
                                onPointerUp={handleComparisonResizeEnd}
                                onPointerCancel={handleComparisonResizeEnd}
                                style={{
                                    position: "absolute",
                                    top: 0,
                                    bottom: 0,
                                    // Offsets start at the padding box: -(10/2 + 2/2) centres the handle on the 2px border
                                    right: "-6px",
                                    width: "10px",
                                    zIndex: 30,
                                    cursor: "col-resize",
                                    touchAction: "none",
                                }}
                            />
                        )}
                    </div>
                )}

                <div
                    className={isComparisonPanel ? "control-panel-fade-in panel-scroll" : "panel-scroll"}
                    style={{
                        position: "absolute",
                        top: "10px",
                        right: "10px",
                        width: `${VIEWER_RIGHT_PANEL_WIDTH_PX}px`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px",
                        alignItems: "stretch",
                        zIndex: 1000,
                        maxHeight: "calc(100vh - 20px)",
                        overflowY: controlsAnimating ? "hidden" : "auto",
                    }}
                >
                    <div
                        className="panel-scroll"
                        style={{
                            ...PANEL_CARD_STYLE,
                            width: "100%",
                            boxSizing: "border-box",
                            padding: "10px",
                            maxHeight: "calc(100vh - 240px)",
                            overflowY: controlsAnimating ? "hidden" : "auto",
                        }}
                    >
                        {hasRankedSamples && (
                            <div>
                                <ConfigProvider theme={SAMPLE_SELECT_THEME}>
                                    <Select<number>
                                        size="small"
                                        value={sampleId}
                                        loading={rankedSamplesLoading}
                                        style={{ width: "100%" }}
                                        suffixIcon={DOWN_ICON}
                                        placeholder="Select sample"
                                        showSearch
                                        optionFilterProp="title"
                                        onChange={(nextSampleId) => onSampleChange(nextSampleId)}
                                        notFoundContent={rankedSamplesLoading ? <Spin size="small" /> : "No ranked samples"}
                                        options={rankedSampleOptions}
                                    />
                                </ConfigProvider>
                            </div>
                        )}

                        <div className={controlsExpanded ? "overlay-collapse" : "overlay-collapse overlay-collapse--hidden"}>
                            {/* Side gutter: the collapse clips overflow, and slider handles at 0/100% poke past the edge */}
                            <div style={{ margin: "0 -8px", padding: "0 8px" }}>
                                <div style={{
                                    marginTop: hasRankedSamples ? "12px" : 0,
                                    paddingTop: hasRankedSamples ? "12px" : 0,
                                    borderTop: hasRankedSamples ? "1px solid #444" : "none",
                                }}>
                                    <div style={{ marginBottom: "12px", paddingBottom: "12px", borderBottom: "1px solid #444" }}>
                                        <ConfigProvider theme={BUTTON_THEME}>
                                            <Dropdown menu={{ items: ENCODE_MENU_ITEMS, onClick: openEncodeTable }} placement="bottomLeft">
                                                <Button size="small" style={{ width: "100%" }}>
                                                    ENCODE Tracks
                                                </Button>
                                            </Dropdown>
                                        </ConfigProvider>

                                        {addedTracks.length > 0 && (
                                            <>
                                                <div
                                                    className="panel-scroll"
                                                    style={{
                                                        marginTop: "8px",
                                                        maxHeight: "200px",
                                                        overflowY: "auto",
                                                        display: "flex",
                                                        flexWrap: "wrap",
                                                        gap: "6px",
                                                        width: "100%",
                                                    }}
                                                    onDragOver={allowMoveDrop}
                                                    onDrop={handleListDrop}
                                                >
                                                    {addedTracks.map((track) => {
                                                        const inBox = trackIdsInMustBox.includes(track.id) || trackIdsInNotBox.includes(track.id);
                                                        return renderTrackTag(track, !inBox && !disabledTrackIds.has(track.id));
                                                    })}
                                                </div>

                                                <div style={{ marginTop: "10px", marginBottom: "4px" }}>
                                                    <ConfigProvider theme={SELECT_THEME}>
                                                        <Select
                                                            key={allFormulas.map((formula) => formula.key).join(",")}
                                                            placeholder="Select a functional formula"
                                                            size="small"
                                                            value={activePreset}
                                                            allowClear
                                                            suffixIcon={DOWN_ICON}
                                                            onClear={clearFormula}
                                                            onChange={(value: string | null) => {
                                                                if (value) applyFormula(value);
                                                            }}
                                                            style={{ width: "100%" }}
                                                            options={allFormulas.map((formula) => ({ value: formula.key, label: formula.label }))}
                                                            optionRender={(option) => {
                                                                const formula = allFormulas.find((f) => f.key === option.value);
                                                                return (
                                                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: "8px" }}>
                                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                                            <div style={{ fontWeight: 600 }}>{option.label}</div>
                                                                            {formula && <div style={{ fontSize: 10, opacity: 0.8 }}>{formula.formula}</div>}
                                                                        </div>
                                                                        {formula?.key.startsWith("custom_") && (
                                                                            <span
                                                                                role="button"
                                                                                tabIndex={-1}
                                                                                onClick={(e) => {
                                                                                    e.stopPropagation();
                                                                                    e.preventDefault();
                                                                                    deleteCustomFormula(formula.key);
                                                                                }}
                                                                                onMouseDown={(e) => e.stopPropagation()}
                                                                                style={{ padding: "2px", cursor: "pointer", color: "rgba(255,255,255,0.5)", flexShrink: 0 }}
                                                                                onMouseEnter={(e) => { e.currentTarget.style.color = "rgba(255, 107, 107, 0.9)"; }}
                                                                                onMouseLeave={(e) => { e.currentTarget.style.color = "rgba(255,255,255,0.5)"; }}
                                                                            >
                                                                                <CloseOutlined style={{ fontSize: 12 }} />
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                );
                                                            }}
                                                        />
                                                    </ConfigProvider>
                                                </div>

                                                <div style={{ marginTop: "8px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", width: "100%" }}>
                                                    {(["must", "not"] as const).map((box) => {
                                                        const isMust = box === "must";
                                                        const boxTracks = (isMust ? trackIdsInMustBox : trackIdsInNotBox).flatMap((id) => {
                                                            const track = addedTracks.find((t) => t.id === id);
                                                            return track ? [track] : [];
                                                        });
                                                        return (
                                                            <div
                                                                key={box}
                                                                onDragOver={allowMoveDrop}
                                                                onDrop={handleBoxDrop(box)}
                                                                style={{
                                                                    minHeight: "44px",
                                                                    padding: "6px",
                                                                    gap: "3px",
                                                                    borderRadius: "4px",
                                                                    display: "flex",
                                                                    flexWrap: "wrap",
                                                                    alignContent: "flex-start",
                                                                    position: "relative",
                                                                    overflow: "hidden",
                                                                    border: isMust ? "1px dashed rgba(0, 217, 255, 0.5)" : "1px dashed rgba(255, 107, 107, 0.5)",
                                                                    background: isMust ? "rgba(0, 217, 255, 0.08)" : "rgba(255, 107, 107, 0.08)",
                                                                }}
                                                            >
                                                                <span style={{
                                                                    position: "absolute",
                                                                    left: "50%",
                                                                    top: "50%",
                                                                    transform: "translate(-50%, -50%)",
                                                                    fontSize: "15px",
                                                                    fontWeight: 600,
                                                                    opacity: 0.12,
                                                                    pointerEvents: "none",
                                                                    userSelect: "none",
                                                                    color: isMust ? "rgba(0, 217, 255, 1)" : "rgba(255, 107, 107, 1)",
                                                                }}>
                                                                    {isMust ? "MUST" : "NOT"}
                                                                </span>
                                                                {boxTracks.map((track) => (
                                                                    <span key={track.id} style={{ display: "inline-block", lineHeight: 0, verticalAlign: "top" }}>
                                                                        {renderTrackTag(track, false, box)}
                                                                    </span>
                                                                ))}
                                                            </div>
                                                        );
                                                    })}
                                                </div>

                                                <div style={{ marginTop: "8px" }}>
                                                    <ConfigProvider theme={BUTTON_THEME}>
                                                        <Button
                                                            size="small"
                                                            disabled={trackIdsInMustBox.length === 0 && trackIdsInNotBox.length === 0}
                                                            onClick={() => {
                                                                setAddFormulaName("");
                                                                setShowAddFormulaModal(true);
                                                            }}
                                                            style={{ width: "100%" }}
                                                        >
                                                            Add
                                                        </Button>
                                                    </ConfigProvider>
                                                </div>
                                                <ConfigProvider theme={ADD_FORMULA_MODAL_THEME}>
                                                    <Modal
                                                        title="Add Custom Formula"
                                                        open={showAddFormulaModal}
                                                        onCancel={() => setShowAddFormulaModal(false)}
                                                        footer={
                                                            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                                                                <Button onClick={() => setShowAddFormulaModal(false)}>Cancel</Button>
                                                                <Button type="primary" disabled={!addFormulaName.trim()} onClick={addCustomFormula}>
                                                                    Confirm
                                                                </Button>
                                                            </div>
                                                        }
                                                        styles={{
                                                            mask: { backgroundColor: "rgba(0, 0, 0, 0.65)" },
                                                            header: { background: "rgba(30, 41, 59, 0.98)", color: "rgba(255, 255, 255, 0.9)" },
                                                            body: { background: "rgba(30, 41, 59, 0.98)" },
                                                            footer: { background: "rgba(30, 41, 59, 0.98)" },
                                                        }}
                                                    >
                                                        <Input
                                                            value={addFormulaName}
                                                            style={{ marginTop: "5px", marginBottom: "5px" }}
                                                            onChange={(e) => setAddFormulaName(e.target.value)}
                                                            placeholder="Enter formula name"
                                                        />
                                                    </Modal>
                                                </ConfigProvider>

                                                {/* Gamma sharpens the tracks, or the formula score while the boxes hold tracks */}
                                                <div style={{ marginTop: "10px" }}>
                                                    <SliderHeader label="Gamma" value={gammaValue} />
                                                    <ConfigProvider theme={SLIDER_THEME}>
                                                        <Slider min={1} max={20} step={1} value={gammaValue} onChange={onGammaChange} style={{ margin: "0" }} />
                                                    </ConfigProvider>
                                                </div>
                                            </>
                                        )}
                                    </div>

                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", marginBottom: "8px" }}>
                                        <span style={{ fontSize: "12px" }}>Gene:</span>
                                        <ConfigProvider theme={SELECT_THEME}>
                                            <Select
                                                placeholder="Select a gene"
                                                size="small"
                                                value={selectedGene}
                                                onChange={setSelectedGene}
                                                loading={genesLoading}
                                                suffixIcon={DOWN_ICON}
                                                style={{ width: "100%" }}
                                                showSearch
                                                allowClear
                                                options={geneOptions}
                                                optionRender={(option) => (
                                                    <div>
                                                        <div>{option.data.label}</div>
                                                        <div style={{ fontSize: "12px", color: "rgba(255,255,255,0.5)" }}>
                                                            {option.data.start.toLocaleString()} - {option.data.end.toLocaleString()}
                                                        </div>
                                                    </div>
                                                )}
                                                notFoundContent={genesLoading ? "Loading genes..." : "No genes found in this region"}
                                            />
                                        </ConfigProvider>
                                    </div>
                                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                        <span style={{ fontSize: "12px" }}>Promoter:</span>
                                        <ConfigProvider theme={SWITCH_THEME}>
                                            <Switch
                                                checked={tssMode}
                                                onChange={setTssMode}
                                                disabled={!selectedGene}
                                                size="small"
                                                style={{ boxShadow: "none", outline: "none" }}
                                            />
                                        </ConfigProvider>
                                    </div>

                                    <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #444" }}>
                                        <div
                                            className="chromhmm-select-wrap"
                                            style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", marginBottom: "8px" }}
                                        >
                                            <span style={{ fontSize: "12px" }}>ChromHMM:</span>
                                            <ConfigProvider theme={CHROMHMM_SELECT_THEME}>
                                                <Select
                                                    placeholder={chromHMMMissing ? "No file" : "Select a state"}
                                                    size="small"
                                                    value={selectedChromHMMState}
                                                    onChange={setSelectedChromHMMState}
                                                    disabled={chromHMMMissing}
                                                    suffixIcon={DOWN_ICON}
                                                    style={{ width: "100%" }}
                                                    showSearch
                                                    allowClear
                                                    options={chromHMMOptions}
                                                    notFoundContent="No states found"
                                                    rootClassName="chromhmm-select-root"
                                                />
                                            </ConfigProvider>
                                        </div>
                                    </div>

                                    <div style={{ marginTop: "12px", paddingTop: "12px", borderTop: "1px solid #444" }}>
                                        <Popover
                                            title={
                                                <span style={{ color: "#fff", padding: "12px 16px 0px 16px", margin: 0, display: "block" }}>
                                                    Select Enhancer Bins ({selectedEnhancerBins.length}/{filteredEnhancerBins.length})
                                                </span>
                                            }
                                            content={
                                                <div style={{ width: "200px", background: "rgba(30, 41, 59, 0.98)", padding: "8px 16px 12px 16px" }}>
                                                    {allEnhancerBins.length > 0 ? (
                                                        <>
                                                            <div
                                                                className="panel-scroll"
                                                                style={{ maxHeight: "300px", overflowY: "auto", overflowX: "hidden", marginBottom: "5px" }}
                                                            >
                                                                <ConfigProvider theme={ENHANCER_CHECKBOX_THEME}>
                                                                    <Checkbox.Group
                                                                        value={selectedEnhancerBins}
                                                                        onChange={(checkedValues) => setSelectedEnhancerBins(checkedValues)}
                                                                        style={{ display: "flex", flexDirection: "column", gap: "3px", width: "100%" }}
                                                                    >
                                                                        {filteredEnhancerBins.map(({ bin, originalIndex }) => {
                                                                            const isCustomBin = customEnhancerBinKeys.has(`${bin.start}:${bin.end}`);
                                                                            return (
                                                                                <Checkbox
                                                                                    key={originalIndex}
                                                                                    value={originalIndex}
                                                                                    style={{ alignItems: "center", color: "rgba(255,255,255,0.85)", width: "100%" }}
                                                                                >
                                                                                    <span style={{
                                                                                        fontSize: "11px",
                                                                                        lineHeight: "1",
                                                                                        color: isCustomBin ? "#D8A865" : "rgba(255,255,255,0.85)",
                                                                                        whiteSpace: "nowrap",
                                                                                    }}>
                                                                                        {bin.start.toLocaleString()} - {bin.end.toLocaleString()}
                                                                                    </span>
                                                                                </Checkbox>
                                                                            );
                                                                        })}
                                                                    </Checkbox.Group>
                                                                </ConfigProvider>
                                                            </div>

                                                            <div style={{ paddingTop: "10px", borderTop: "1px solid rgba(100, 116, 139, 0.5)" }}>
                                                                <Button
                                                                    size="small"
                                                                    block
                                                                    loading={enhancerAnalysisLoading}
                                                                    disabled={analyzeDisabled}
                                                                    onClick={handleEnhancerAnalysis}
                                                                    style={disabledAwareStyle(analyzeDisabled)}
                                                                >
                                                                    Analyze E-P
                                                                </Button>
                                                            </div>
                                                        </>
                                                    ) : (
                                                        <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", padding: "8px 0" }}>
                                                            No enhancer bins in this region.
                                                        </div>
                                                    )}
                                                </div>
                                            }
                                            trigger="click"
                                            // antd keeps opened popover content mounted; this list renders a checkbox per bin
                                            destroyOnHidden
                                            open={enhancerBinsPopoverOpen}
                                            onOpenChange={setEnhancerBinsPopoverOpen}
                                            placement="left"
                                            align={{ offset: [-18, 0] }}
                                            styles={{
                                                root: { background: "transparent" },
                                                container: { padding: 0, background: "rgba(30, 41, 59, 0.98)", border: "1px solid rgba(100, 116, 139, 0.5)" },
                                            }}
                                        >
                                            <Button
                                                size="small"
                                                disabled={enhancerBinsDisabled}
                                                icon={<FilterOutlined style={{ fontSize: "12px" }} />}
                                                style={{ width: "100%", ...disabledAwareStyle(enhancerBinsDisabled) }}
                                                title={distanceMatrixMissing ? "Upload distance matrix (NPZ) to enable Enhancer Bins" : undefined}
                                            >
                                                Enhancer Bins
                                            </Button>
                                        </Popover>

                                        <div style={{ marginTop: "10px" }}>
                                            <SliderHeader label="Track Opacity" value={`${Math.round(pipelineOpacity * 100)}%`} />
                                            <ConfigProvider theme={SLIDER_THEME}>
                                                <Slider min={0} max={1} step={0.05} value={pipelineOpacity} onChange={setPipelineOpacity} style={{ margin: "0" }} />
                                            </ConfigProvider>
                                        </div>

                                        <div style={{ marginTop: "8px" }}>
                                            <Popover
                                                content={
                                                    <div style={{ width: "320px", background: "rgba(30, 41, 59, 0.98)", padding: "12px 16px" }}>
                                                        <div style={{ marginBottom: "12px", paddingBottom: "12px", borderBottom: "1px solid rgba(100, 116, 139, 0.5)" }}>
                                                            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                                                <ConfigProvider theme={SWITCH_THEME}>
                                                                    <Switch
                                                                        size="small"
                                                                        checked={showAnalysisResult}
                                                                        onChange={setShowAnalysisResult}
                                                                        disabled={!hasAnalysis}
                                                                        style={{ boxShadow: "none", outline: "none" }}
                                                                    />
                                                                </ConfigProvider>
                                                                <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.85)" }}>Show Results</span>
                                                            </div>
                                                        </div>

                                                        {/* The reserved scrollbar gutter stops rows re-wrapping when the list grows past 300px */}
                                                        <div
                                                            className="panel-scroll"
                                                            style={{ maxHeight: "300px", overflowY: "auto", overflowX: "hidden", scrollbarGutter: "stable" }}
                                                        >
                                                            <div style={{
                                                                position: "sticky",
                                                                top: 0,
                                                                zIndex: 1,
                                                                marginBottom: "8px",
                                                                paddingBottom: "8px",
                                                                fontSize: "11px",
                                                                fontWeight: "bold",
                                                                color: "#fff",
                                                                display: "flex",
                                                                justifyContent: "space-between",
                                                                alignItems: "center",
                                                                background: "rgba(30, 41, 59, 0.98)",
                                                            }}>
                                                                <span>Selected Samples ({selectedSubtypeKeys.size}/{MAX_COMPARISON_SAMPLES})</span>
                                                                <ConfigProvider theme={BUTTON_THEME}>
                                                                    <Button
                                                                        size="small"
                                                                        onClick={() => setShowSampleComparison(true)}
                                                                        disabled={selectedSubtypeKeys.size === 0}
                                                                        style={{ fontSize: "10px", padding: "0 6px", height: "20px", lineHeight: "18px" }}
                                                                    >
                                                                        Show
                                                                    </Button>
                                                                </ConfigProvider>
                                                            </div>
                                                            {availableKValues.length > 0 ? (
                                                                <ConfigProvider theme={COMBINATION_TREE_THEME}>
                                                                    <Tree
                                                                        className="subtype-tree-container"
                                                                        checkable
                                                                        selectable={false}
                                                                        switcherIcon={<DownOutlined style={{ color: "rgba(255,255,255,0.65)" }} />}
                                                                        checkedKeys={selectedCombinationKeys}
                                                                        expandedKeys={[...expandedKKeys, ...expandedComboKeys]}
                                                                        onExpand={(_keys, { node, expanded }) => {
                                                                            const key = String(node.key);
                                                                            const setExpanded = key.startsWith("k-") ? setExpandedKKeys : setExpandedComboKeys;
                                                                            setExpanded((prev) => (expanded ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key)));
                                                                            if (key.startsWith("combo-") && expanded) {
                                                                                const combo = significantCombinations[parseInt(key.replace("combo-", ""), 10)];
                                                                                if (combo && combinationStructureData[key] === undefined && loadingCombinationKey !== key) {
                                                                                    loadCombinationStructure(key, combo.bead_ids);
                                                                                }
                                                                            }
                                                                        }}
                                                                        onCheck={(checkedKeys) => {
                                                                            const keys = Array.isArray(checkedKeys) ? checkedKeys : checkedKeys.checked;
                                                                            setSelectedCombinationKeys(keys.map(String));
                                                                        }}
                                                                        treeData={combinationTreeData}
                                                                        // antd virtualises the tree only when it has a height; 260px plus the sticky
                                                                        // header fits the 300px wrapper.
                                                                        height={260}
                                                                        defaultExpandAll
                                                                        style={{ background: "transparent", width: "100%" }}
                                                                    />
                                                                </ConfigProvider>
                                                            ) : (
                                                                <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", padding: "8px" }}>
                                                                    No combinations available.
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                }
                                                trigger="click"
                                                // antd keeps opened popover content mounted, which would keep the tree rendering
                                                destroyOnHidden
                                                open={kValuesPopoverOpen}
                                                onOpenChange={setKValuesPopoverOpen}
                                                // Hung by its top edge (see K_POPOVER_ANCHOR_PX); a named placement keeps the arrow styled
                                                placement="leftTop"
                                                align={{ offset: [-18, K_POPOVER_BUTTON_HALF_PX - K_POPOVER_ANCHOR_PX] }}
                                                styles={{
                                                    root: { background: "transparent" },
                                                    container: { padding: 0, background: "rgba(30, 41, 59, 0.98)", border: "1px solid rgba(100, 116, 139, 0.5)" },
                                                    // Arrow level with the button: top is the edge of its 16px box (antd rotates it with transform)
                                                    arrow: { top: K_POPOVER_ANCHOR_PX, marginTop: -8 },
                                                }}
                                            >
                                                <Button
                                                    size="small"
                                                    icon={<UnorderedListOutlined style={{ fontSize: "12px" }} />}
                                                    style={{ width: "100%", ...disabledAwareStyle(combinationsDisabled) }}
                                                    disabled={combinationsDisabled}
                                                    title={distanceMatrixMissing ? "Upload distance matrix (NPZ) to enable Filter Combinations" : undefined}
                                                >
                                                    Filter Combinations
                                                    {significantCombinations.length > 0
                                                        ? ` (${selectedCombinationKeys.filter((k) => k.startsWith("combo-")).length}/${significantCombinations.length})`
                                                        : ""}
                                                </Button>
                                            </Popover>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="controls-collapse-toggle"
                            aria-label={controlsExpanded ? "Collapse controls" : "Expand controls"}
                            aria-expanded={controlsExpanded}
                            title={controlsExpanded ? "Collapse controls" : "Expand controls"}
                            onClick={toggleControls}
                        >
                            {/* Wide, flat chevron: antd's DownOutlined is too tall for this slim foot */}
                            <svg
                                width="18"
                                height="6"
                                viewBox="0 0 18 6"
                                fill="none"
                                aria-hidden="true"
                                style={{ transform: controlsExpanded ? "rotate(180deg)" : "none", transition: "transform 0.3s ease" }}
                            >
                                <polyline points="1,1 9,5 17,1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        </button>
                    </div>
                </div>

                <div
                    className={isComparisonPanel ? "control-panel-fade-in-left" : undefined}
                    style={{
                        position: "absolute",
                        top: "10px",
                        left: "10px",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: "8px",
                    }}
                >
                    <div className={showInfoPanel ? "overlay-collapse" : "overlay-collapse overlay-collapse--hidden"}>
                        {/* Unpadded layer: the card's own padding and border could not collapse to 0 */}
                        <div>
                            <div style={{ ...PANEL_CARD_STYLE, padding: "15px", fontSize: "12px", maxWidth: "220px", textAlign: "left" }}>
                                <div style={{ marginBottom: "10px", fontSize: "11px", color: "rgba(255, 255, 255, 0.9)", lineHeight: 1.5, textAlign: "left" }}>
                                    <div><strong>Cell Line:</strong> {cellLine}</div>
                                    <div><strong>ChrID:</strong> {chrId}</div>
                                    <div><strong>Region:</strong> {startValue.toLocaleString()} – {endValue.toLocaleString()}</div>
                                    <div><strong>Sample ID:</strong> {sampleId}</div>
                                </div>
                                <div style={{
                                    borderTop: "1px solid rgba(100, 116, 139, 0.4)",
                                    paddingTop: "10px",
                                    marginBottom: "10px",
                                    fontWeight: "bold",
                                    textAlign: "left",
                                }}>
                                    Bead Colors:
                                </div>
                                {BEAD_LEGEND.map(({ color, label }) => (
                                    <div key={label} style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
                                        <div style={{ width: "12px", height: "12px", backgroundColor: color, marginRight: "6px", borderRadius: "2px" }} />
                                        {label}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                    {hoveredBeadIndex !== null && hoveredBeadIndex < beads.length && (
                        <div style={{ ...PANEL_CARD_STYLE, padding: "10px 15px", fontSize: "11px", maxWidth: "220px", textAlign: "left", lineHeight: 1.5 }}>
                            <div style={{ fontWeight: "bold", marginBottom: "4px" }}>Hovered Bead:</div>
                            <div><strong>Index:</strong> {hoveredBeadIndex}</div>
                            <div>
                                <strong>Range:</strong> {(startValue + hoveredBeadIndex * binSize).toLocaleString()} – {Math.min(startValue + (hoveredBeadIndex + 1) * binSize, endValue).toLocaleString()}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            <ConfigProvider theme={ENCODE_MODAL_THEME}>
                <Modal
                    rootClassName="encode-track-modal"
                    title="Select ENCODE Tracks"
                    width="80vw"
                    open={trackTableModalVisible}
                    onCancel={closeTrackTableModal}
                    styles={{
                        mask: { backgroundColor: "rgba(0, 0, 0, 0.65)" },
                        container: { border: "1px solid rgba(100, 116, 139, 0.5)", borderRadius: "8px", backgroundColor: "rgba(30, 41, 59, 0.98)" },
                        header: { backgroundColor: "rgba(30, 41, 59, 0.98)", color: "rgba(255, 255, 255, 0.9)" },
                        body: { borderBottom: "1px solid rgba(100, 116, 139, 0.3)", backgroundColor: "rgba(30, 41, 59, 0.98)" },
                        footer: { backgroundColor: "rgba(30, 41, 59, 0.98)" },
                    }}
                    footer={[
                        <Button key="back" onClick={closeTrackTableModal}>
                            Cancel
                        </Button>,
                        <Button key="submit" type="primary" onClick={confirmTrackSelection} disabled={selectedTrackData.length === 0}>
                            OK ({selectedTrackData.length} selected)
                        </Button>,
                    ]}
                >
                    {trackDataSource.length === 0 ? (
                        <div style={{ textAlign: "center", padding: "40px" }}>
                            <Spin size="large" />
                            <div style={{ marginTop: "20px", color: "rgba(255, 255, 255, 0.6)" }}>Loading track data...</div>
                        </div>
                    ) : (
                        <Table
                            key={tableKey}
                            bordered
                            dataSource={trackDataSource}
                            rowKey="Accession"
                            columns={trackTableColumns}
                            rowSelection={rowSelection}
                            pagination={{
                                pageSize: 10,
                                showSizeChanger: false,
                                showTotal: (total) => `Total ${total} tracks`,
                            }}
                            scroll={{ x: "max-content", y: "60vh" }}
                            size="small"
                        />
                    )}
                </Modal>
            </ConfigProvider>
        </div>
    );
}

/** Idle time before a panel scrollbar fades out. */
const SCROLLBAR_IDLE_FADE_MS = 1000;

/**
 * Shows a .panel-scroll scrollbar while its list scrolls (CSS has no :scrolling state). One delegated
 * capture-phase listener covers every list, since scroll events do not bubble; antd's virtual lists
 * fade their own scrollbars.
 */
function useFadingScrollbars() {
    useEffect(() => {
        const timers = new Map<HTMLElement, number>();

        const onScroll = (event: Event) => {
            const el = event.target;
            if (!(el instanceof HTMLElement) || !el.classList.contains("panel-scroll")) return;
            window.clearTimeout(timers.get(el));
            el.classList.add("is-scrolling");
            timers.set(el, window.setTimeout(() => {
                el.classList.remove("is-scrolling");
                timers.delete(el);
            }, SCROLLBAR_IDLE_FADE_MS));
        };

        document.addEventListener("scroll", onScroll, true);
        return () => {
            document.removeEventListener("scroll", onScroll, true);
            timers.forEach((id, el) => {
                window.clearTimeout(id);
                el.classList.remove("is-scrolling");
            });
            timers.clear();
        };
    }, []);
}

/** Icon-only header switch, lit like the Data button while its overlay is shown. */
function HeaderToggleButton({ icon, active, label, onClick }: {
    icon: React.ReactNode;
    active: boolean;
    label: string;
    onClick: () => void;
}) {
    return (
        <Tooltip title={label} placement="bottom">
            <Button
                size="middle"
                icon={icon}
                aria-label={label}
                aria-pressed={active}
                onClick={onClick}
                style={{
                    background: active ? "rgba(0, 217, 255, 0.15)" : "transparent",
                    color: active ? "#00d9ff" : "rgba(255, 255, 255, 0.55)",
                    border: `1px solid ${active ? "rgba(0, 217, 255, 0.4)" : "rgba(100, 116, 139, 0.6)"}`,
                    borderRadius: "6px",
                    transition: "background 0.3s ease, color 0.3s ease, border-color 0.3s ease",
                }}
            />
        </Tooltip>
    );
}

const menuLabelStyle = (disabled: boolean): React.CSSProperties => ({
    padding: "4px 8px",
    color: disabled ? "rgba(255, 255, 255, 0.4)" : "rgba(255, 255, 255, 0.85)",
});

/** Header, the main panel and an optional side-by-side comparison panel. */
export default function ChromosomeViewer3D({ sessionId, cellLine, chrId, startValue, endValue, sampleId }: ChromosomeViewerProps) {
    useFadingScrollbars();
    const navigate = useNavigate();
    const [, setSearchParams] = useSearchParams();
    const [uploadModalOpen, setUploadModalOpen] = useState(false);
    const [showInfoPanel, setShowInfoPanel] = useState(true);
    const [showHeatmap, setShowHeatmap] = useState(true);
    const [uploadedSessions, setUploadedSessions] = useState<Array<ComparisonParams & { sessionId: string }>>([]);
    const [comparisonParams, setComparisonParams] = useState<ComparisonParams | null>(null);
    const [mainGamma, setMainGamma] = useState(5);
    const [comparisonGamma, setComparisonGamma] = useState(5);
    const [isClosing, setIsClosing] = useState(false);
    const [rightPanelReady, setRightPanelReady] = useState(false);
    const [isLayoutTransitioning, setIsLayoutTransitioning] = useState(false);
    const closeTimerRef = useRef<number | null>(null);
    const transitionTimerRef = useRef<number | null>(null);

    useEffect(() => () => {
        if (closeTimerRef.current != null) window.clearTimeout(closeTimerRef.current);
        if (transitionTimerRef.current != null) window.clearTimeout(transitionTimerRef.current);
    }, []);

    // Dims the main panel while the split animates, masking the jump of its resizing canvas
    const startLayoutTransition = useCallback(() => {
        setIsLayoutTransitioning(true);
        if (transitionTimerRef.current != null) window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = window.setTimeout(() => {
            transitionTimerRef.current = null;
            setIsLayoutTransitioning(false);
        }, LAYOUT_TRANSITION_MS);
    }, []);

    const openComparison = useCallback((params: ComparisonParams) => {
        setComparisonParams(params);
        startLayoutTransition();
    }, [startLayoutTransition]);

    const handleCloseComparison = useCallback(() => {
        if (closeTimerRef.current != null) return;
        setIsClosing(true);
        setRightPanelReady(false);
        startLayoutTransition();
        closeTimerRef.current = window.setTimeout(() => {
            closeTimerRef.current = null;
            setComparisonParams(null);
            setIsClosing(false);
        }, LAYOUT_TRANSITION_MS);
    }, [startLayoutTransition]);

    // The comparison panel mounts once the split has finished opening
    useEffect(() => {
        if (!comparisonParams || isClosing) return;
        const timer = window.setTimeout(() => setRightPanelReady(true), LAYOUT_TRANSITION_MS);
        return () => window.clearTimeout(timer);
    }, [comparisonParams, isClosing]);

    const comparisonExpanded = Boolean(comparisonParams && !isClosing);

    const handleMainSampleChange = useCallback((nextSampleId: number) => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set("sampleId", String(nextSampleId));
            return next;
        }, { replace: true });
    }, [setSearchParams]);

    const handleComparisonSampleChange = useCallback((nextSampleId: number) => {
        setComparisonParams((prev) => (prev ? { ...prev, sampleId: nextSampleId } : prev));
    }, []);

    useEffect(() => {
        getAllUploadSessions()
            .then((sessions) => setUploadedSessions(sessions.map((s) => ({
                sessionId: s.sessionId,
                cellLine: s.cellLine,
                chrId: s.chrId,
                startValue: s.startValue,
                endValue: s.endValue,
                sampleId: s.selectedSampleId ?? s.sampleIds[0] ?? 0,
            }))))
            .catch(() => setUploadedSessions([]));
    }, [uploadModalOpen]);

    const handleDeleteUploadedSession = useCallback(async (e: React.MouseEvent, deletedId: string) => {
        e.stopPropagation();
        try {
            await deleteUploadSession(deletedId);
            setUploadedSessions((prev) => prev.filter((s) => s.sessionId !== deletedId));
            if (comparisonParams?.sessionId === deletedId) {
                setComparisonParams(null);
                setRightPanelReady(false);
            }
            if (sessionId === deletedId) navigate("/");
            message.success("Data deleted");
        } catch (err) {
            message.error(`Failed to delete: ${err instanceof Error ? err.message : "Unknown error"}`);
        }
    }, [comparisonParams, sessionId, navigate]);

    // Datasets already on screen are listed but disabled
    const dataMenuItems: MenuProps["items"] = useMemo(() => {
        const shown: ComparisonParams[] = [{ sessionId, cellLine, chrId, startValue, endValue, sampleId }];
        if (comparisonParams) shown.push(comparisonParams);

        const exampleItems: NonNullable<MenuProps["items"]> = EXAMPLE_DATASETS.map((dataset) => {
            const disabled = shown.some((view) => !view.sessionId
                && view.cellLine === dataset.cellLine
                && view.chrId === dataset.chrId
                && view.startValue === dataset.startValue
                && view.endValue === dataset.endValue
                && view.sampleId === dataset.sampleId);
            return {
                key: exampleLabel(dataset),
                label: <span style={{ ...menuLabelStyle(disabled), display: "block" }}>{exampleLabel(dataset)}</span>,
                disabled,
                onClick: () => openComparison(dataset),
            };
        });
        const uploadItems: NonNullable<MenuProps["items"]> = uploadedSessions.map((session) => {
            const disabled = shown.some((view) => view.sessionId === session.sessionId);
            return {
                key: `upload-${session.sessionId}`,
                label: (
                    <span style={{ ...menuLabelStyle(disabled), display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                        <span style={{ flex: 1, minWidth: 0 }}>
                            {session.cellLine}-{session.chrId}-{session.startValue}-{session.endValue} (Uploaded)
                        </span>
                        <DeleteOutlined
                            style={{ fontSize: "12px", color: "rgba(255, 100, 100, 0.85)", flexShrink: 0 }}
                            onClick={(e) => handleDeleteUploadedSession(e, session.sessionId)}
                            title="Delete"
                        />
                    </span>
                ),
                disabled,
                onClick: () => openComparison(session),
            };
        });
        if (uploadItems.length === 0) return exampleItems;
        return [
            ...exampleItems,
            {
                key: "upload-divider",
                disabled: true,
                label: <div style={{ height: 1, background: "rgba(148, 163, 184, 0.6)", margin: "4px 0", pointerEvents: "none" }} />,
                style: { padding: "0 8px", minHeight: 9, cursor: "default" },
            },
            ...uploadItems,
        ];
    }, [sessionId, cellLine, chrId, startValue, endValue, sampleId, comparisonParams, uploadedSessions, openComparison, handleDeleteUploadedSession]);

    return (
        <div style={{ width: "100%", height: "100vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <header
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 10px 12px 15px",
                    borderBottom: "1px solid rgba(100, 116, 139, 0.3)",
                    background: "rgba(15, 23, 42, 0.95)",
                    flexShrink: 0,
                }}
            >
                <span
                    role="button"
                    tabIndex={0}
                    onClick={() => navigate("/")}
                    onKeyDown={(e) => e.key === "Enter" && navigate("/")}
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "20px",
                        fontWeight: 600,
                        color: "#fff",
                        letterSpacing: "-0.5px",
                        cursor: "pointer",
                        userSelect: "none",
                    }}
                >
                    <img
                        src={`${import.meta.env.BASE_URL}Images/Sail_without_text_background_cropped.png`}
                        alt="Sail logo"
                        style={{ width: "20px", height: "20px", objectFit: "contain" }}
                    />
                    Sail
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <HeaderToggleButton
                        icon={<ProfileOutlined />}
                        active={showInfoPanel}
                        label="Toggle info panel"
                        onClick={() => setShowInfoPanel((v) => !v)}
                    />
                    <HeaderToggleButton
                        icon={<HeatMapOutlined />}
                        active={showHeatmap}
                        label="Toggle distance heatmaps"
                        onClick={() => setShowHeatmap((v) => !v)}
                    />
                    <Button
                        size="middle"
                        icon={<UploadOutlined />}
                        onClick={() => setUploadModalOpen(true)}
                        style={{
                            fontSize: "13px",
                            fontWeight: 500,
                            background: "transparent",
                            color: "rgba(255, 255, 255, 0.85)",
                            border: "1px solid rgba(100, 116, 139, 0.6)",
                            borderRadius: "6px",
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                        }}
                    >
                        Upload
                    </Button>
                    <Dropdown
                        menu={{
                            items: dataMenuItems,
                            style: {
                                width: "360px",
                                minWidth: "360px",
                                maxWidth: "360px",
                                padding: 0,
                                background: "rgba(30, 41, 59, 0.98)",
                                border: "1px solid rgba(100, 116, 139, 0.5)",
                                borderRadius: "8px",
                            },
                        }}
                        trigger={["hover"]}
                        placement="bottomRight"
                        styles={{ root: { width: "360px", padding: 0 } }}
                    >
                        <Button
                            size="middle"
                            icon={<DatabaseOutlined />}
                            style={{
                                fontSize: "13px",
                                fontWeight: 500,
                                background: "rgba(0, 217, 255, 0.15)",
                                color: "#00d9ff",
                                border: "1px solid rgba(0, 217, 255, 0.4)",
                                borderRadius: "6px",
                                display: "flex",
                                alignItems: "center",
                                gap: "6px",
                            }}
                        >
                            Data
                        </Button>
                    </Dropdown>
                </div>
            </header>

            <UploadModal open={uploadModalOpen} onClose={() => setUploadModalOpen(false)} />

            <div style={{ flex: 1, display: "flex", flexDirection: "row", minHeight: 0, overflow: "hidden", contain: "layout" }}>
                <div
                    style={{
                        flex: 1,
                        position: "relative",
                        minWidth: 0,
                        minHeight: 0,
                        flexBasis: comparisonExpanded ? "50%" : "100%",
                        transition: "flex-basis 0.6s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.25s ease",
                        transform: "translateZ(0)",
                        contain: "layout",
                        opacity: isLayoutTransitioning ? 0.82 : 1,
                    }}
                >
                    <ChromosomeViewerPanel
                        sessionId={sessionId}
                        cellLine={cellLine}
                        chrId={chrId}
                        startValue={startValue}
                        endValue={endValue}
                        sampleId={sampleId}
                        viewKey="main"
                        gammaValue={mainGamma}
                        onGammaChange={setMainGamma}
                        onSampleChange={handleMainSampleChange}
                        showInfoPanel={showInfoPanel}
                        showHeatmap={showHeatmap}
                    />
                </div>
                <div
                    style={{
                        flex: 1,
                        flexBasis: comparisonExpanded ? "50%" : "0%",
                        minWidth: 0,
                        position: "relative",
                        borderLeft: comparisonExpanded ? "1px solid rgba(100, 116, 139, 0.4)" : "none",
                        overflow: "hidden",
                        background: SCENE_BACKGROUND,
                        transition: "flex-basis 0.6s cubic-bezier(0.25, 0.46, 0.45, 0.94), border-color 0.4s ease",
                        display: "flex",
                        transform: "translateZ(0)",
                        contain: "layout",
                    }}
                >
                    {comparisonParams && rightPanelReady && (
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <ChromosomeViewerPanel
                                {...comparisonParams}
                                viewKey="comparison"
                                gammaValue={comparisonGamma}
                                onGammaChange={setComparisonGamma}
                                onSampleChange={handleComparisonSampleChange}
                                onClose={handleCloseComparison}
                                showInfoPanel={showInfoPanel}
                                showHeatmap={showHeatmap}
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
