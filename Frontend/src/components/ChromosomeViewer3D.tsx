import { useEffect, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import apiClient, {
    type SampleData,
    type TracksBinnedDataResponse,
} from "../api/client";

interface ChromosomeViewerProps {
    cellLine?: string;
    chrId?: string;
    startValue?: number;
    endValue?: number;
    sampleId?: number;
    trackNames?: string[];
    normalize?: boolean;
}

interface BeadData {
    position: [number, number, number];
    trackValues: number[];
    sampleData: SampleData;
}

// Color palette for different track regions
const TRACK_COLORS = [
    "#ff6b6b", // Red
    "#4ecdc4", // Cyan
    "#45b7d1", // Blue
    "#f9ca24", // Yellow
    "#6c5ce7", // Purple
    "#00d2d3", // Teal
    "#ff9ff3", // Pink
    "#54a0ff", // Light Blue
];

// Component to create the irregular chromosome pipeline mesh
function ChromosomePipeline({ beads, scale }: { beads: BeadData[]; scale: number }) {
    const geometry = new THREE.BufferGeometry();
    const vertices: number[] = [];
    const indices: number[] = [];
    const colors: number[] = [];

    const numTracks = beads[0]?.trackValues.length || 5;
    const baseRadius = 1.5;
    const radiusScale = 2.5;

    // Interpolation factor for smoothing (add intermediate points between beads)
    const smoothingSteps = 2; // Number of interpolated points between each pair of beads

    // Function to interpolate between two beads
    const interpolateBeads = (current: BeadData, next: BeadData, t: number) => {
        return {
            position: [
                current.position[0] + (next.position[0] - current.position[0]) * t,
                current.position[1] + (next.position[1] - current.position[1]) * t,
                current.position[2] + (next.position[2] - current.position[2]) * t,
            ] as [number, number, number],
            trackValues: current.trackValues.map((val, idx) => 
                val + (next.trackValues[idx] - val) * t
            ),
            sampleData: current.sampleData,
        };
    };

    // Generate interpolated beads for smoother curves
    const interpolatedBeads: BeadData[] = [];
    for (let i = 0; i < beads.length; i++) {
        interpolatedBeads.push(beads[i]);
        
        if (i < beads.length - 1) {
            // Add intermediate points
            for (let step = 1; step <= smoothingSteps; step++) {
                const t = step / (smoothingSteps + 1);
                const interpolated = interpolateBeads(
                    beads[i],
                    beads[i + 1],
                    t
                );
                interpolatedBeads.push(interpolated);
            }
        }
    }

    // Create cross-section vertices for each bead position (irregular polygon)
    const crossSections: THREE.Vector3[][] = interpolatedBeads.map((bead, beadIndex) => {
        // Get tangent direction for proper orientation
        let tangent = new THREE.Vector3(0, 0, 1);
        if (beadIndex < interpolatedBeads.length - 1) {
            const nextBead = interpolatedBeads[beadIndex + 1];
            tangent = new THREE.Vector3(
                nextBead.position[0] - bead.position[0],
                nextBead.position[1] - bead.position[1],
                nextBead.position[2] - bead.position[2]
            ).normalize();
        } else if (beadIndex > 0) {
            const prevBead = interpolatedBeads[beadIndex - 1];
            tangent = new THREE.Vector3(
                bead.position[0] - prevBead.position[0],
                bead.position[1] - prevBead.position[1],
                bead.position[2] - prevBead.position[2]
            ).normalize();
        }

        // Create perpendicular basis
        let right = new THREE.Vector3();
        let up = new THREE.Vector3(0, 1, 0);

        if (Math.abs(tangent.dot(up)) > 0.99) {
            up = new THREE.Vector3(0, 0, 1);
        }

        right.crossVectors(tangent, up).normalize();
        up.crossVectors(right, tangent).normalize();

        // Create polygon vertices based on track values
        const sectionVertices: THREE.Vector3[] = [];
        for (let i = 0; i < numTracks; i++) {
            const angle = (i / numTracks) * Math.PI * 2;
            const trackValue = bead.trackValues[i];
            const radius = baseRadius + trackValue * radiusScale;

            const localX = Math.cos(angle) * radius;
            const localY = Math.sin(angle) * radius;

            const worldPos = new THREE.Vector3(
                bead.position[0] * scale + right.x * localX + up.x * localY,
                bead.position[1] * scale + right.y * localX + up.y * localY,
                bead.position[2] * scale + right.z * localX + up.z * localY
            );

            sectionVertices.push(worldPos);
        }

        return sectionVertices;
    });

    // Build vertices array
    crossSections.forEach((section) => {
        section.forEach((vertex) => {
            vertices.push(vertex.x, vertex.y, vertex.z);
        });
    });

    // Build vertex colors based on which track vertex it corresponds to
    crossSections.forEach(() => {
        for (let i = 0; i < numTracks; i++) {
            const color = new THREE.Color(TRACK_COLORS[i % TRACK_COLORS.length]);
            colors.push(color.r, color.g, color.b);
        }
    });

    // Build faces connecting consecutive cross-sections
    for (let i = 0; i < interpolatedBeads.length - 1; i++) {
        for (let j = 0; j < numTracks; j++) {
            const nextJ = (j + 1) % numTracks;

            const i0 = i * numTracks + j;
            const i1 = i * numTracks + nextJ;
            const i2 = (i + 1) * numTracks + j;
            const i3 = (i + 1) * numTracks + nextJ;

            // Two triangles per quad
            indices.push(i0, i2, i1);
            indices.push(i1, i2, i3);
        }
    }

    // Set geometry attributes
    const positionAttribute = new THREE.Float32BufferAttribute(vertices, 3);
    const colorAttribute = new THREE.Float32BufferAttribute(colors, 3);
    geometry.setAttribute('position', positionAttribute);
    geometry.setAttribute('color', colorAttribute);
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    return (
        <mesh geometry={geometry}>
            <meshStandardMaterial
                vertexColors
                side={THREE.DoubleSide}
                transparent
                opacity={0.85}
                metalness={0.3}
                roughness={0.4}
            />
        </mesh>
    );
}

// Main 3D scene component
function ChromosomeScene({
    beads,
}: {
    beads: BeadData[];
}) {
    // Calculate scale based on positions
    const positions = beads.map((b) => b.position);
    const maxCoord = Math.max(...positions.flatMap((p) => p.map(Math.abs)));
    const scale = maxCoord > 0 ? 50 / maxCoord : 1;

    return (
        <group>
            {/* Continuous irregular chromosome pipeline */}
            <ChromosomePipeline beads={beads} scale={scale} />

            {/* Ambient lighting */}
            <ambientLight intensity={0.6} />
            <directionalLight position={[10, 10, 5]} intensity={1} />
            <pointLight position={[-10, -10, -5]} intensity={0.5} />
        </group>
    );
}

// Main component
export default function ChromosomeViewer3D({
    cellLine = "Calu3",
    chrId = "chr8",
    startValue = 127200000,
    endValue = 127750000,
    sampleId = 0,
    trackNames = ["DNase", "H3K4me1", "H3K4me3", "H3K27ac", "H3K27me3"],
    normalize = true,
}: ChromosomeViewerProps) {
    const [beads, setBeads] = useState<BeadData[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);

                // Fetch sample data (3D positions)
                const sampleResponse = await apiClient.getSampleData({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    sampleId: sampleId,
                });

                // Fetch tracks data (binned values)
                const tracksResponse = await apiClient.getTracksBinnedData({
                    cell_line: cellLine,
                    chrId: chrId,
                    start_value: startValue,
                    end_value: endValue,
                    tracks: trackNames,
                    normalize: normalize,
                });

                // Match track values to sample positions
                const beadsData = matchBeadsToTracks(
                    sampleResponse.data,
                    tracksResponse,
                    trackNames,
                );

                setBeads(beadsData);
                setError(null);
            } catch (err) {
                setError(err instanceof Error ? err.message : "Failed to load data");
                console.error("Error loading chromosome data:", err);
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [cellLine, chrId, startValue, endValue, sampleId, trackNames, normalize]);

    if (loading) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "600px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#000",
                }}
            >
                <div style={{ color: "#fff", fontSize: "18px" }}>
                    Loading chromosome data...
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div
                style={{
                    width: "100%",
                    height: "600px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    background: "#000",
                }}
            >
                <div style={{ color: "#ff4444", fontSize: "18px" }}>Error: {error}</div>
            </div>
        );
    }

    return (
        <div style={{ width: "100%", height: "600px", position: "relative" }}>
            <Canvas
                camera={{ position: [0, 0, 100], fov: 60 }}
                style={{ background: "#000" }}
            >
                <ChromosomeScene beads={beads} />
                <OrbitControls enableZoom={true} enablePan={true} enableRotate={true} />
            </Canvas>

            {/* Legend */}
            <div
                style={{
                    position: "absolute",
                    top: "10px",
                    right: "10px",
                    background: "rgba(0, 0, 0, 0.8)",
                    color: "#fff",
                    padding: "15px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    maxWidth: "250px",
                }}
            >
                <h4 style={{ margin: "0 0 10px 0" }}>Chromosome 3D Structure</h4>
                <div>
                    <strong>Region:</strong> {chrId}:{startValue}-{endValue}
                </div>
                <div>
                    <strong>Positions:</strong> {beads.length}
                </div>
                <div style={{ marginTop: "10px" }}>
                    <strong>Track Vertices:</strong>
                    {trackNames.map((name, i) => (
                        <div
                            key={i}
                            style={{
                                marginLeft: "10px",
                                display: "flex",
                                alignItems: "center",
                                marginTop: "4px",
                            }}
                        >
                            <div
                                style={{
                                    width: "12px",
                                    height: "12px",
                                    backgroundColor: TRACK_COLORS[i % TRACK_COLORS.length],
                                    marginRight: "6px",
                                    borderRadius: "2px",
                                }}
                            />
                            {name}
                        </div>
                    ))}
                </div>
                <div style={{ marginTop: "10px", fontSize: "10px", opacity: 0.7 }}>
                    Drag to rotate • Scroll to zoom
                    <br />
                    Irregular tube shape per track signals
                </div>
            </div>
        </div>
    );
}

// Helper function to match beads to track data
function matchBeadsToTracks(
    sampleData: SampleData[],
    tracksResponse: TracksBinnedDataResponse,
    trackNames: string[],
): BeadData[] {
    const { bin_size, start_value } = tracksResponse;

    return sampleData.map((sample) => {
        // Calculate which bin this sample falls into
        const samplePosition = sample.start_value;
        const binIndex = Math.floor((samplePosition - start_value) / bin_size);

        // Extract track values for this bin
        const trackValues = trackNames.map((trackName) => {
            const trackData = tracksResponse.tracks[trackName];
            if (trackData && trackData.data && binIndex < trackData.data.length) {
                return trackData.data[binIndex];
            }
            return 0;
        });

        return {
            position: [sample.x, sample.y, sample.z],
            trackValues,
            sampleData: sample,
        };
    });
}
