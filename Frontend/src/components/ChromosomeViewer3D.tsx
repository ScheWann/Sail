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

// Component to create connected pipeline from all beads
function ChromosomePipeline({ beads }: { beads: BeadData[] }) {
    const numTracks = beads[0]?.trackValues.length || 5;
    const beadRadius = 0.8;
    const maxRadarRadius = 50;

    if (beads.length < 2) return null;

    // Calculate radar vertices for each bead with consistent coordinate system
    const beadRadarVertices = beads.map((bead, beadIndex) => {
        const position = [
            bead.position[0] * 1,
            bead.position[1] * 1,
            bead.position[2] * 1,
        ];

        // Calculate local coordinate system for this bead
        let tangent = new THREE.Vector3(0, 0, 1); // default direction
        
        // Calculate tangent direction from neighboring beads
        if (beadIndex > 0 && beadIndex < beads.length - 1) {
            // Use direction from previous to next bead
            const prevPos = [
                beads[beadIndex - 1].position[0] * 1,
                beads[beadIndex - 1].position[1] * 1,
                beads[beadIndex - 1].position[2] * 1,
            ];
            const nextPos = [
                beads[beadIndex + 1].position[0] * 1,
                beads[beadIndex + 1].position[1] * 1,
                beads[beadIndex + 1].position[2] * 1,
            ];
            
            tangent = new THREE.Vector3(
                nextPos[0] - prevPos[0],
                nextPos[1] - prevPos[1],
                nextPos[2] - prevPos[2]
            ).normalize();
        } else if (beadIndex === 0 && beads.length > 1) {
            // First bead: use direction to next bead
            const nextPos = [
                beads[1].position[0] * 1,
                beads[1].position[1] * 1,
                beads[1].position[2] * 1,
            ];
            
            tangent = new THREE.Vector3(
                nextPos[0] - position[0],
                nextPos[1] - position[1],
                nextPos[2] - position[2]
            ).normalize();
        } else if (beadIndex === beads.length - 1 && beads.length > 1) {
            // Last bead: use direction from previous bead
            const prevPos = [
                beads[beadIndex - 1].position[0] * 1,
                beads[beadIndex - 1].position[1] * 1,
                beads[beadIndex - 1].position[2] * 1,
            ];
            
            tangent = new THREE.Vector3(
                position[0] - prevPos[0],
                position[1] - prevPos[1],
                position[2] - prevPos[2]
            ).normalize();
        }

        // Use a global reference direction to ensure consistency
        const globalUp = new THREE.Vector3(0, 0, 1); // Global reference direction
        let right = new THREE.Vector3();
        let up = new THREE.Vector3();
        
        // Create right vector perpendicular to both tangent and global up
        right.crossVectors(tangent, globalUp);
        
        // If tangent is parallel to globalUp, use alternative reference
        if (right.length() < 0.001) {
            const altUp = new THREE.Vector3(1, 0, 0);
            right.crossVectors(tangent, altUp);
        }
        
        right.normalize();
        
        // Calculate up vector to complete the orthogonal basis
        up.crossVectors(right, tangent).normalize();

        const vertices: THREE.Vector3[] = [];
        for (let i = 0; i < numTracks; i++) {
            const angle = (i / numTracks) * Math.PI * 2;
            const trackValue = bead.trackValues[i];
            
            const minRadius = beadRadius * 1.05;
            const radius = minRadius + trackValue * maxRadarRadius;
            
            // Calculate local 2D coordinates
            const localX = Math.cos(angle) * radius;
            const localY = Math.sin(angle) * radius;
            
            // Transform to world coordinates using local basis
            const worldPos = new THREE.Vector3(
                position[0] + right.x * localX + up.x * localY,
                position[1] + right.y * localX + up.y * localY,
                position[2] + right.z * localX + up.z * localY
            );

            vertices.push(worldPos);
        }
        return vertices;
    });

    // Create geometry for the pipeline
    const geometry = new THREE.BufferGeometry();
    const vertices: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    // Add all radar vertices to the geometry
    beadRadarVertices.forEach((beadVertices) => {
        beadVertices.forEach((vertex) => {
            vertices.push(vertex.x, vertex.y, vertex.z);
        });
    });

    // Add colors for all vertices
    beadRadarVertices.forEach(() => {
        for (let i = 0; i < numTracks; i++) {
            const color = new THREE.Color(TRACK_COLORS[i % TRACK_COLORS.length]);
            colors.push(color.r, color.g, color.b);
        }
    });

    // Create faces connecting consecutive beads
    for (let beadIdx = 0; beadIdx < beads.length - 1; beadIdx++) {
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            const nextTrackIdx = (trackIdx + 1) % numTracks;

            // Current bead vertices
            const i0 = beadIdx * numTracks + trackIdx;
            const i1 = beadIdx * numTracks + nextTrackIdx;
            
            // Next bead vertices  
            const i2 = (beadIdx + 1) * numTracks + trackIdx;
            const i3 = (beadIdx + 1) * numTracks + nextTrackIdx;

            // Create two triangles forming a quad between beads
            indices.push(i0, i2, i1);
            indices.push(i1, i2, i3);
        }
    }

    // Create wireframe connections between corresponding vertices of adjacent beads
    const wireframeGeometry = new THREE.BufferGeometry();
    const wireframeVertices: number[] = [];
    const wireframeColors: number[] = [];

    // Create radar plot polygon outlines for each bead
    const radarPolygonGeometry = new THREE.BufferGeometry();
    const radarPolygonVertices: number[] = [];
    const radarPolygonColors: number[] = [];

    for (let beadIdx = 0; beadIdx < beads.length - 1; beadIdx++) {
        // Regular track connections between adjacent beads
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            // Connect corresponding vertices between adjacent beads
            const currentVertex = beadRadarVertices[beadIdx][trackIdx];
            const nextVertex = beadRadarVertices[beadIdx + 1][trackIdx];

            wireframeVertices.push(
                currentVertex.x, currentVertex.y, currentVertex.z,
                nextVertex.x, nextVertex.y, nextVertex.z
            );

            const color = new THREE.Color(TRACK_COLORS[trackIdx % TRACK_COLORS.length]);
            wireframeColors.push(color.r, color.g, color.b);
            wireframeColors.push(color.r, color.g, color.b);
        }
    }

    // Create radar plot polygon outlines for each bead
    for (let beadIdx = 0; beadIdx < beads.length; beadIdx++) {
        const beadVertices = beadRadarVertices[beadIdx];
        
        // Connect consecutive track vertices to form polygon outline
        for (let trackIdx = 0; trackIdx < numTracks; trackIdx++) {
            const nextTrackIdx = (trackIdx + 1) % numTracks;
            
            const currentVertex = beadVertices[trackIdx];
            const nextVertex = beadVertices[nextTrackIdx];

            radarPolygonVertices.push(
                currentVertex.x, currentVertex.y, currentVertex.z,
                nextVertex.x, nextVertex.y, nextVertex.z
            );

            // Use white color for radar polygon outlines
            const polygonColor = new THREE.Color("#ffffff");
            radarPolygonColors.push(polygonColor.r, polygonColor.g, polygonColor.b);
            radarPolygonColors.push(polygonColor.r, polygonColor.g, polygonColor.b);
        }
    }

    // Set geometry attributes
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    wireframeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wireframeVertices, 3));
    wireframeGeometry.setAttribute('color', new THREE.Float32BufferAttribute(wireframeColors, 3));

    radarPolygonGeometry.setAttribute('position', new THREE.Float32BufferAttribute(radarPolygonVertices, 3));
    radarPolygonGeometry.setAttribute('color', new THREE.Float32BufferAttribute(radarPolygonColors, 3));

    return (
        <group>
            {/* Regular track connections - colored lines */}
            <lineSegments geometry={wireframeGeometry}>
                <lineBasicMaterial
                    vertexColors
                    linewidth={2}
                    transparent
                    opacity={0.7}
                />
            </lineSegments>

            {/* Radar plot polygon outlines - white lines */}
            <lineSegments geometry={radarPolygonGeometry}>
                <lineBasicMaterial
                    vertexColors
                    linewidth={3}
                    transparent
                    opacity={0.9}
                />
            </lineSegments>
        </group>
    );
}

// Component for individual bead spheres
function BeadSphere({ position }: { position: [number, number, number] }) {
    const beadRadius = 0.8;
    
    return (
        <mesh position={position}>
            <sphereGeometry args={[beadRadius, 16, 16]} />
            <meshStandardMaterial
                color="#cccccc"
                transparent
                opacity={0.8}
                metalness={0.2}
                roughness={0.6}
            />
        </mesh>
    );
}

// Component to render all beads  
function BeadsDisplay({ beads }: { beads: BeadData[] }) {
    const scale = 1; // Fixed scale multiplier as requested
    
    return (
        <group>
            {beads.map((bead, index) => {
                const scaledPosition: [number, number, number] = [
                    bead.position[0] * scale,
                    bead.position[1] * scale,
                    bead.position[2] * scale,
                ];
                
                return (
                    <BeadSphere key={index} position={scaledPosition} />
                );
            })}
        </group>
    );
}

// Main 3D scene component
function ChromosomeScene({
    beads,
}: {
    beads: BeadData[];
}) {
    return (
        <group>
            {/* Individual bead spheres */}
            <BeadsDisplay beads={beads} />
            
            {/* Connected pipeline with track surfaces */}
            <ChromosomePipeline beads={beads} />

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
                <h4 style={{ margin: "0 0 10px 0" }}>Chromosome Pipeline & Beads</h4>
                <div>
                    <strong>Region:</strong> {chrId}:{startValue}-{endValue}
                </div>
                <div>
                    <strong>Positions:</strong> {beads.length}
                </div>
                <div style={{ marginTop: "10px" }}>
                    <strong>Track Surfaces:</strong>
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
                    Colored lines: track connections
                    <br />
                    White lines: radar plot outlines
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

    // Debug logging
    console.log("Track response:", tracksResponse);
    console.log("Sample data length:", sampleData.length);
    console.log("Bin size:", bin_size, "Start value:", start_value);

    return sampleData.map((sample, sampleIndex) => {
        // Use the sample index directly to map to track data
        // since samples should be ordered by genomic position
        const binIndex = sampleIndex;

        // Extract track values for this sample/bin
        const trackValues = trackNames.map((trackName) => {
            const trackData = tracksResponse.tracks[trackName];
            if (trackData && trackData.data && binIndex < trackData.data.length) {
                return trackData.data[binIndex];
            }
            return 0;
        });

        // Debug logging for first few samples
        if (sampleIndex < 3) {
            console.log(`Sample ${sampleIndex}:`, {
                position: [sample.x, sample.y, sample.z],
                genomicPos: sample.start_value,
                binIndex,
                trackValues,
            });
        }

        return {
            position: [sample.x, sample.y, sample.z],
            trackValues,
            sampleData: sample,
        };
    });
}
