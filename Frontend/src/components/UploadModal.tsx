import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Modal, Upload, Input, Button, Form, message, Space, Typography, Select, ConfigProvider } from 'antd';
import {
  UploadOutlined,
  DeleteOutlined,
  PlusOutlined,
  LoadingOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DownOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useLoading } from '../contexts/LoadingContext';
import apiClient, { type BinnedTrack } from '../api/client';
import { parseHicCsv, readCsv, splitCsvLine, type HicContact } from '../utils/parsers';
import { generateSessionId, storeUploadSession } from '../utils/uploadIndexedDB';

const { Text } = Typography;

const ID_COLUMNS = ['pid', 'id'];
const POSITION_COLUMNS = ['cell_line', 'chrid', 'sampleid', 'start_value', 'end_value', 'x', 'y', 'z'];
/** τ = 80 nm + bead diameter (see Scripts/enhancer_process.ipynb). */
const REGULATION_DISTANCE_OFFSET = 80;
/** Spinner shown after a bigBed or .npz is picked; both are only read on submit. */
const PICK_FEEDBACK_MS = 400;

const LABEL_STYLE: CSSProperties = { color: 'rgba(255, 255, 255, 0.9)' };
const ICON_STYLE: CSSProperties = { color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 };
const DRAGGER_STYLE: CSSProperties = { borderColor: 'rgba(100, 116, 139, 0.6)', background: 'rgba(30, 41, 59, 0.5)' };
const DRAGGER_TEXT_STYLE: CSSProperties = { color: 'rgba(255, 255, 255, 0.42)' };

const UPLOAD_MODAL_THEME = {
  token: {
    colorBorder: 'rgba(100, 116, 139, 0.6)',
    colorTextPlaceholder: 'rgba(255, 255, 255, 0.45)',
    colorText: 'rgba(255, 255, 255, 0.85)',
    colorBgContainer: 'rgba(55, 65, 81, 0.9)',
    colorBgElevated: 'rgba(45, 55, 72, 0.98)',
    controlOutline: 'transparent',
    controlOutlineWidth: 0,
  },
  components: {
    Modal: {
      contentBg: 'rgba(30, 41, 59, 0.98)',
      headerBg: 'rgba(30, 41, 59, 0.98)',
      titleColor: 'rgba(255, 255, 255, 0.9)',
      colorText: 'rgba(255, 255, 255, 0.85)',
      colorIcon: 'rgba(255, 255, 255, 0.6)',
      colorIconHover: 'rgba(255, 255, 255, 0.9)',
    },
    Form: {
      labelColor: 'rgba(255, 255, 255, 0.85)',
      colorText: 'rgba(255, 255, 255, 0.85)',
      colorTextDescription: 'rgba(255, 255, 255, 0.5)',
    },
    Upload: {
      colorBorder: 'rgba(100, 116, 139, 0.6)',
      colorFillAlter: 'rgba(30, 41, 59, 0.6)',
    },
    Select: {
      colorBgContainer: 'rgba(55, 65, 81, 0.9)',
      colorBorder: 'rgba(100, 116, 139, 0.6)',
      colorText: 'rgba(255, 255, 255, 0.85)',
      colorTextPlaceholder: 'rgba(255, 255, 255, 0.45)',
      activeBorderColor: 'rgba(100, 116, 139, 0.6)',
      activeShadow: 'none',
      controlOutline: 'transparent',
      controlOutlineWidth: 0,
    },
    Input: {
      colorBgContainer: 'rgba(55, 65, 81, 0.9)',
      colorBorder: 'rgba(100, 116, 139, 0.6)',
      colorText: 'rgba(255, 255, 255, 0.85)',
      colorTextPlaceholder: 'rgba(255, 255, 255, 0.45)',
    },
    Button: {
      defaultBg: 'rgba(55, 65, 81, 0.9)',
      defaultBorderColor: 'rgba(100, 116, 139, 0.6)',
      defaultColor: 'rgba(255, 255, 255, 0.85)',
      colorPrimary: 'rgba(96, 165, 180, 0.75)',
      colorPrimaryHover: 'rgba(110, 180, 195, 0.85)',
      colorPrimaryBorder: 'rgba(96, 165, 180, 0.5)',
    },
    Progress: {
      colorPrimary: 'rgba(96, 165, 180, 0.85)',
    },
  },
};

interface PositionMeta {
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleIds: number[];
  resolution: number;
}

interface TrackDraft {
  id: number;
  name: string;
  file?: File;
  loading: boolean;
  bins?: BinnedTrack;
}

/** Region, samples and bead resolution of a 3D position CSV, or why it cannot be used. */
function inspectPositionCsv(text: string): PositionMeta | { error: string } {
  const { header, lines } = readCsv(text);
  if (lines.length === 0) return { error: 'CSV must have header and at least one data row' };
  const idColumn = header.find((name) => ID_COLUMNS.includes(name));
  if (!idColumn) return { error: `CSV must have "id" or "pid" column. Found: ${header.join(', ')}` };
  const missing = POSITION_COLUMNS.find((name) => !header.includes(name));
  if (missing) return { error: `Missing required column: ${missing}. Found: ${header.join(', ')}` };

  const [idCol, sampleCol, startCol, endCol] = [idColumn, 'sampleid', 'start_value', 'end_value'].map((name) =>
    header.indexOf(name),
  );
  const beadsPerSample = new Map<number, number>();
  let cellLine = '';
  let chrId = '';
  let startValue = Infinity;
  let endValue = -Infinity;
  for (const line of lines) {
    const values = splitCsvLine(line);
    const [id, sampleId, start, end] = [idCol, sampleCol, startCol, endCol].map((col) => parseInt(values[col], 10));
    if (values.length < header.length || [id, sampleId, start, end].some(Number.isNaN)) continue;
    beadsPerSample.set(sampleId, (beadsPerSample.get(sampleId) ?? 0) + 1);
    cellLine ||= values[header.indexOf('cell_line')];
    chrId ||= values[header.indexOf('chrid')];
    startValue = Math.min(startValue, start);
    endValue = Math.max(endValue, end);
  }
  if (beadsPerSample.size === 0) return { error: 'No valid data rows found' };

  const beadCounts = [...beadsPerSample.values()];
  const minBeads = Math.min(...beadCounts);
  const maxBeads = Math.max(...beadCounts);
  const resolution = Math.round((endValue - startValue) / minBeads);
  if (resolution !== Math.round((endValue - startValue) / maxBeads)) {
    return { error: `Inconsistent beads per sample (${minBeads}-${maxBeads}). Cannot infer resolution.` };
  }
  if (resolution <= 0) return { error: 'Cannot infer a positive bead resolution' };
  const sampleIds = [...beadsPerSample.keys()].sort((a, b) => a - b);
  return { cellLine, chrId, startValue, endValue, sampleIds, resolution };
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Unknown error');

const trackLabel = (track: TrackDraft) => track.name.trim() || track.file?.name || 'Track';

function FieldLabel({ children }: { children: ReactNode }) {
  return <span style={LABEL_STYLE}>{children}</span>;
}

function FileStatus({ name, loading, detail }: { name: string; loading: boolean; detail?: ReactNode }) {
  return (
    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
      {loading ? <LoadingOutlined spin style={ICON_STYLE} /> : <CheckCircleOutlined style={ICON_STYLE} />}
      <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>{loading ? `Loading ${name}...` : name}</Text>
      {!loading && detail}
    </div>
  );
}

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
}

function UploadModal({ open, onClose }: UploadModalProps) {
  const navigate = useNavigate();
  const { startLoading, updateProgress, finishLoading } = useLoading();
  const nextTrackId = useRef(0);
  const [positionFile, setPositionFile] = useState<File | null>(null);
  const [positionCsvText, setPositionCsvText] = useState('');
  const [positionInfo, setPositionInfo] = useState<PositionMeta | { error: string } | null>(null);
  const [tracks, setTracks] = useState<TrackDraft[]>([]);
  const [chromHMMFile, setChromHMMFile] = useState<File | null>(null);
  const [distanceMatrixFile, setDistanceMatrixFile] = useState<File | null>(null);
  const [hicFile, setHicFile] = useState<File | null>(null);
  const [hicContacts, setHicContacts] = useState<HicContact[] | null>(null);
  const [selectedSampleId, setSelectedSampleId] = useState<number | null>(null);
  const [beadDiameterText, setBeadDiameterText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [csvLoading, setCsvLoading] = useState(false);
  const [chromHMMLoading, setChromHMMLoading] = useState(false);
  const [npzLoading, setNpzLoading] = useState(false);
  const [hicLoading, setHicLoading] = useState(false);

  const meta = positionInfo && !('error' in positionInfo) ? positionInfo : null;
  const metaError = positionInfo && 'error' in positionInfo ? positionInfo.error : null;

  const updateTrack = (id: number, patch: Partial<TrackDraft>) => {
    setTracks((prev) => prev.map((track) => (track.id === id ? { ...track, ...patch } : track)));
  };

  const processTrack = async (id: number, file: File, name: string, positionMeta: PositionMeta) => {
    updateTrack(id, { loading: true });
    try {
      const result = await apiClient.processTrackFile({
        chrId: positionMeta.chrId,
        start_value: positionMeta.startValue,
        end_value: positionMeta.endValue,
        track_name: name,
        resolution: positionMeta.resolution,
        file,
      });
      const bins = result.tracks[name];
      if (!bins) throw new Error('No track data returned');
      updateTrack(id, { loading: false, bins });
    } catch (err) {
      message.error(`Track "${name}" failed: ${errorText(err)}`);
      updateTrack(id, { loading: false });
    }
  };

  // Tracks picked before the position CSV was read are binned once its region is known.
  const processPendingTracks = useEffectEvent((positionMeta: PositionMeta) => {
    for (const track of tracks) {
      if (track.file && !track.bins && !track.loading) {
        processTrack(track.id, track.file, trackLabel(track), positionMeta);
      }
    }
  });

  useEffect(() => {
    if (meta) processPendingTracks(meta);
  }, [meta]);

  const handlePositionFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      message.error('Position file must be .csv');
      return;
    }
    setPositionFile(file);
    setCsvLoading(true);
    try {
      const text = await file.text();
      const info = inspectPositionCsv(text);
      setPositionCsvText(text);
      setPositionInfo(info);
      if (!('error' in info)) {
        setSelectedSampleId(info.sampleIds[0]);
        // Data binned for a previous CSV does not match the new region
        setTracks((prev) => prev.map((track) => ({ ...track, bins: undefined })));
      }
    } catch {
      message.error('Failed to read CSV file');
    } finally {
      setCsvLoading(false);
    }
  };

  const handleHicFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      message.error('Hi-C file must be .csv');
      return;
    }
    setHicFile(file);
    setHicLoading(true);
    try {
      const { contacts, error } = parseHicCsv(await file.text());
      if (error) message.error(`Hi-C CSV: ${error}`);
      setHicContacts(error ? null : contacts);
    } catch {
      message.error('Failed to read Hi-C CSV file');
    } finally {
      setHicLoading(false);
    }
  };

  const pickFile = (
    file: File,
    extensions: string[],
    errorMessage: string,
    setFile: (file: File) => void,
    setLoading: (loading: boolean) => void,
  ) => {
    if (!extensions.some((extension) => file.name.toLowerCase().endsWith(extension))) {
      message.error(errorMessage);
      return;
    }
    setFile(file);
    setLoading(true);
    setTimeout(() => setLoading(false), PICK_FEEDBACK_MS);
  };

  const addTrack = () => {
    const id = nextTrackId.current++;
    setTracks((prev) => [...prev, { id, name: '', loading: false }]);
  };

  const chooseTrackFile = (track: TrackDraft, file: File) => {
    const name = track.name.trim() || file.name;
    updateTrack(track.id, { file, name, bins: undefined });
    if (meta) processTrack(track.id, file, name, meta);
  };

  const beadDiameter = Number(beadDiameterText);
  const beadDiameterValid = beadDiameterText.trim() !== '' && Number.isFinite(beadDiameter) && beadDiameter > 0;
  const tracksReady = tracks.every((track) => !track.file || track.bins);
  const canSubmit = Boolean(
    meta && beadDiameterValid && tracksReady && !csvLoading && !chromHMMLoading && !npzLoading && !hicLoading,
  );
  const submitHint = !beadDiameterValid
    ? 'Please enter the bead diameter'
    : !tracksReady
      ? 'Please wait for track processing to complete'
      : undefined;

  const handleSubmit = async () => {
    if (!meta) return;
    const sampleId = selectedSampleId ?? meta.sampleIds[0];
    setSubmitting(true);
    startLoading();
    try {
      let chromHMMProcessedCsv: string | null = null;
      if (chromHMMFile) {
        updateProgress(40, 'Processing ChromHMM...');
        try {
          const result = await apiClient.processChromHMMFile({
            chrId: meta.chrId,
            start_value: meta.startValue,
            end_value: meta.endValue,
            resolution: meta.resolution,
            file: chromHMMFile,
          });
          chromHMMProcessedCsv = result.csv;
        } catch (err) {
          message.error(`ChromHMM processing failed: ${errorText(err)}`);
        }
      }

      updateProgress(55, 'Storing data...');
      const sessionId = generateSessionId();
      await storeUploadSession({
        sessionId,
        positionCsvText,
        resolution: meta.resolution,
        cellLine: meta.cellLine,
        chrId: meta.chrId,
        startValue: meta.startValue,
        endValue: meta.endValue,
        sampleIds: meta.sampleIds,
        selectedSampleId: sampleId,
        regulationThreshold: REGULATION_DISTANCE_OFFSET + beadDiameter,
        tracks: tracks.flatMap((track) =>
          track.file && track.bins
            ? [{ name: trackLabel(track), data: track.bins.normalized, raw: track.bins.raw }]
            : [],
        ),
        chromHMMProcessedCsv,
        distanceMatrixBlob: distanceMatrixFile,
        hicData: hicContacts?.length ? hicContacts : null,
      });

      updateProgress(62, 'Opening viewer...');
      onClose();
      const searchParams = new URLSearchParams({
        sessionId,
        cellLine: meta.cellLine,
        chrId: meta.chrId,
        startValue: meta.startValue.toString(),
        endValue: meta.endValue.toString(),
        sampleId: sampleId.toString(),
      });
      navigate(`/viewer?${searchParams}`);
    } catch (err) {
      console.error('Upload error:', err);
      message.error(`Upload failed: ${errorText(err)}`);
      finishLoading();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ConfigProvider theme={UPLOAD_MODAL_THEME}>
      <Modal
        title="Upload Data"
        open={open}
        onCancel={submitting ? undefined : onClose}
        closable={!submitting}
        mask={false}
        width={580}
        footer={null}
        destroyOnHidden
        className="upload-modal"
        styles={{
          wrapper: { backgroundColor: 'transparent' },
          header: {
            backgroundColor: 'rgba(30, 41, 59, 0.92)',
            color: 'rgba(255, 255, 255, 0.9)',
            paddingBottom: 10,
            borderBottom: '1px solid rgba(100, 116, 139, 0.3)',
          },
          body: {
            maxHeight: '70vh',
            overflowY: 'auto',
            overflowX: 'hidden',
            backgroundColor: 'rgba(30, 41, 59, 0.92)',
            color: 'rgba(255, 255, 255, 0.85)',
          },
        }}
      >
        <Form layout="vertical">
          <Form.Item label={<FieldLabel>3D Position CSV</FieldLabel>} required>
            <Upload.Dragger
              beforeUpload={(file) => {
                handlePositionFile(file);
                return false;
              }}
              maxCount={1}
              accept=".csv"
              showUploadList={false}
              style={DRAGGER_STYLE}
            >
              <p className="ant-upload-drag-icon">
                <UploadOutlined style={{ fontSize: 32, color: 'rgba(96, 165, 180, 0.85)' }} />
              </p>
              <p className="ant-upload-text" style={DRAGGER_TEXT_STYLE}>Click or drag .csv file here</p>
              <p className="ant-upload-hint" style={{ color: 'rgba(255, 255, 255, 0.5)' }}>
                Columns: id, cell_line, chrid, sampleid, start_value, end_value, x, y, z
              </p>
            </Upload.Dragger>
            {positionFile && (
              <div style={{ marginTop: 8 }}>
                {csvLoading ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <LoadingOutlined spin style={ICON_STYLE} />
                    <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>Loading {positionFile.name}...</Text>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <CheckCircleOutlined style={{ ...ICON_STYLE, flexShrink: 0 }} />
                      <Text style={{ color: 'rgba(255, 255, 255, 0.85)' }}>{positionFile.name}</Text>
                      {metaError && <Text style={{ color: '#ff6b6b' }}>— {metaError}</Text>}
                    </div>
                    {meta && (
                      <div style={{ fontSize: 11, color: 'rgba(255, 255, 255, 0.45)', paddingLeft: 22 }}>
                        {meta.sampleIds.length} sample(s), resolution={meta.resolution}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </Form.Item>

          <Form.Item
            label={<FieldLabel>Bead Diameter (nm)</FieldLabel>}
            required
            validateStatus={beadDiameterText !== '' && !beadDiameterValid ? 'error' : undefined}
          >
            <Input
              placeholder="e.g. 34.292"
              inputMode="decimal"
              value={beadDiameterText}
              onChange={(e) => setBeadDiameterText(e.target.value)}
            />
          </Form.Item>

          <Form.Item label={<FieldLabel>Select sample to view</FieldLabel>}>
            <div className="upload-sample-select-wrap">
              <Select
                className="upload-sample-select"
                classNames={{ popup: { root: 'upload-sample-select-dropdown' } }}
                style={{ width: '100%' }}
                suffixIcon={<DownOutlined style={{ color: 'rgba(255, 255, 255, 0.45)' }} />}
                value={meta ? (selectedSampleId ?? meta.sampleIds[0]) : undefined}
                onChange={(value) => setSelectedSampleId(value)}
                disabled={!meta}
                placeholder={meta ? undefined : 'Upload position CSV first'}
                options={meta?.sampleIds.map((id) => ({ label: `Sample ${id}`, value: id })) ?? []}
              />
            </div>
          </Form.Item>

          <Form.Item label={<FieldLabel>Tracks</FieldLabel>}>
            {tracks.map((track) => (
              <Space key={track.id} style={{ marginBottom: 8, display: 'flex', alignItems: 'center', width: '100%' }}>
                <Upload
                  beforeUpload={(file) => {
                    chooseTrackFile(track, file);
                    return false;
                  }}
                  maxCount={1}
                  accept=".bigwig,.bw"
                  showUploadList={false}
                >
                  <Button size="small" icon={<UploadOutlined />} style={{ height: 32 }}>
                    Track
                  </Button>
                </Upload>
                <Input
                  placeholder="Track name"
                  value={track.name}
                  onChange={(e) => updateTrack(track.id, { name: e.target.value })}
                  style={{ width: 180, height: 32 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {track.file &&
                    (track.loading ? (
                      <LoadingOutlined spin style={ICON_STYLE} />
                    ) : track.bins ? (
                      <CheckCircleOutlined style={ICON_STYLE} />
                    ) : (
                      <ClockCircleOutlined
                        style={{ color: 'rgba(255, 255, 255, 0.45)', fontSize: 14 }}
                        title="Upload position CSV to process"
                      />
                    ))}
                  <Button
                    type="text"
                    icon={<DeleteOutlined />}
                    onClick={() => setTracks((prev) => prev.filter((t) => t.id !== track.id))}
                    style={{ height: 32, minWidth: 32, padding: 0, color: 'rgba(255, 255, 255, 0.5)' }}
                    className="upload-delete-track-btn"
                  />
                </div>
              </Space>
            ))}
            <Button type="dashed" onClick={addTrack} icon={<PlusOutlined />} block>
              Add track
            </Button>
          </Form.Item>

          <Form.Item label={<FieldLabel>ChromHMM bigBed</FieldLabel>}>
            <Upload.Dragger
              beforeUpload={(file) => {
                pickFile(file, ['.bigbed', '.bb'], 'ChromHMM file must be .bigBed or .bb', setChromHMMFile, setChromHMMLoading);
                return false;
              }}
              maxCount={1}
              accept=".bigBed,.bb"
              showUploadList={false}
              style={DRAGGER_STYLE}
            >
              <p className="ant-upload-text" style={DRAGGER_TEXT_STYLE}>Click or drag .bigBed file here</p>
            </Upload.Dragger>
            {chromHMMFile && <FileStatus name={chromHMMFile.name} loading={chromHMMLoading} />}
          </Form.Item>

          <Form.Item label={<FieldLabel>Distance Matrix</FieldLabel>}>
            <Upload.Dragger
              beforeUpload={(file) => {
                pickFile(file, ['.npz'], 'Distance matrix must be .npz format', setDistanceMatrixFile, setNpzLoading);
                return false;
              }}
              maxCount={1}
              accept=".npz"
              showUploadList={false}
              style={DRAGGER_STYLE}
            >
              <p className="ant-upload-text" style={DRAGGER_TEXT_STYLE}>Click or drag .npz file here</p>
            </Upload.Dragger>
            {distanceMatrixFile && <FileStatus name={distanceMatrixFile.name} loading={npzLoading} />}
          </Form.Item>

          <Form.Item label={<FieldLabel>Hi-C</FieldLabel>}>
            <Upload.Dragger
              beforeUpload={(file) => {
                handleHicFile(file);
                return false;
              }}
              maxCount={1}
              accept=".csv"
              showUploadList={false}
              style={DRAGGER_STYLE}
            >
              <p className="ant-upload-text" style={DRAGGER_TEXT_STYLE}>Click or drag .csv file here</p>
            </Upload.Dragger>
            {hicFile && (
              <FileStatus
                name={hicFile.name}
                loading={hicLoading}
                detail={
                  hicContacts && (
                    <Text style={{ fontSize: 11, color: 'rgba(255, 255, 255, 0.45)' }}>({hicContacts.length} rows)</Text>
                  )
                }
              />
            )}
          </Form.Item>

          <Form.Item className="upload-submit-form-item" style={{ marginBottom: 0 }}>
            <Button
              className="upload-submit-btn"
              type="primary"
              onClick={handleSubmit}
              loading={submitting}
              disabled={!canSubmit || submitting}
              block
              size="large"
              title={canSubmit ? undefined : submitHint}
            >
              Upload
            </Button>
          </Form.Item>
        </Form>
      </Modal>
    </ConfigProvider>
  );
}

export default UploadModal;
