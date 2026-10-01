import { useState, useEffect } from 'react';
import { Modal, Upload, Input, Button, Form, message, Space, Typography, Select, ConfigProvider } from 'antd';
import { UploadOutlined, DeleteOutlined, PlusOutlined, LoadingOutlined, CheckCircleOutlined, ClockCircleOutlined, DownOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useLoading } from '../contexts/LoadingContext';
import apiClient from '../api/client';
import {
  storeUploadSession,
  deleteUploadSession,
  generateSessionId,
  type UploadSession,
  type UploadedTrack,
} from '../utils/uploadIndexedDB';

const { Text } = Typography;

const ALT_ID_COLUMNS = ['pid', 'id']; // Accept pid or id for bead order

interface ParsedPositionRow {
  id: number;
  cell_line: string;
  chrid: string;
  sampleid: number;
  start_value: number;
  end_value: number;
  x: number;
  y: number;
  z: number;
}

interface ParsedHicRow {
  cell_line: string;
  chrid: string;
  ibp: number;
  jbp: number;
  fq: number;
  fdr: number;
  rawc: number;
}

function parseAndValidateHicCsv(
  text: string
): { rows: ParsedHicRow[]; error?: string } {
  const lines = text.trim().split('\n');
  if (lines.length < 2) {
    return { rows: [], error: 'CSV must have header and at least one data row' };
  }
  const header = lines[0].toLowerCase().replace(/\s/g, '');
  const headers = header.split(',').map((h) => h.trim().toLowerCase());
  const required = ['cell_line', 'chrid', 'ibp', 'jbp', 'fq', 'fdr', 'rawc'];
  for (const col of required) {
    if (!headers.includes(col)) {
      return {
        rows: [],
        error: `Missing required column: ${col}. Found: ${headers.join(', ')}`,
      };
    }
  }

  const colIdx = (name: string) => headers.indexOf(name);
  const rows: ParsedHicRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const values = line.split(',').map((v) => v.trim());
    if (values.length < headers.length) continue;
    const ibp = parseInt(values[colIdx('ibp')], 10);
    const jbp = parseInt(values[colIdx('jbp')], 10);
    const fq = parseFloat(values[colIdx('fq')]);
    const fdr = parseFloat(values[colIdx('fdr')]);
    const rawc = parseFloat(values[colIdx('rawc')]);
    if (isNaN(ibp) || isNaN(jbp)) continue;
    rows.push({
      cell_line: values[colIdx('cell_line')],
      chrid: values[colIdx('chrid')],
      ibp,
      jbp,
      fq: isNaN(fq) ? 0 : fq,
      fdr: isNaN(fdr) ? 0 : fdr,
      rawc: isNaN(rawc) ? 0 : rawc,
    });
  }

  if (rows.length === 0) {
    return { rows: [], error: 'No valid data rows found' };
  }
  return { rows };
}

interface UploadModalProps {
  open: boolean;
  onClose: () => void;
  /** If false, close modal without navigating after upload (e.g. when opened from viewer) */
  navigateOnSuccess?: boolean;
}

function parseAndValidatePositionCsv(text: string): {
  rows: ParsedPositionRow[];
  cellLine: string;
  chrId: string;
  startValue: number;
  endValue: number;
  sampleIds: number[];
  resolution: number;
  error?: string;
} {
  const cleanCsvValue = (v: string): string => v.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim();
  const lines = text.trim().split('\n');
  if (lines.length < 2) {
    return { rows: [], cellLine: '', chrId: '', startValue: 0, endValue: 0, sampleIds: [], resolution: 0, error: 'CSV must have header and at least one data row' };
  }
  const header = lines[0].toLowerCase().replace(/\s/g, '');
  const headers = header.split(',').map((h) => h.trim().toLowerCase());
  const idCol = headers.find((h) => ALT_ID_COLUMNS.includes(h));
  if (!idCol) {
    return {
      rows: [],
      cellLine: '',
      chrId: '',
      startValue: 0,
      endValue: 0,
      sampleIds: [],
      resolution: 0,
      error: `CSV must have "id" or "pid" column. Found: ${headers.join(', ')}`,
    };
  }
  for (const col of ['cell_line', 'chrid', 'sampleid', 'start_value', 'end_value', 'x', 'y', 'z']) {
    if (!headers.includes(col)) {
      return {
        rows: [],
        cellLine: '',
        chrId: '',
        startValue: 0,
        endValue: 0,
        sampleIds: [],
        resolution: 0,
        error: `Missing required column: ${col}. Found: ${headers.join(', ')}`,
      };
    }
  }

  const colIdx = (name: string) => headers.indexOf(name);
  const rows: ParsedPositionRow[] = [];
  const sampleIdSet = new Set<number>();
  const beadsPerSample = new Map<number, number>();
  let cellLine = '';
  let chrId = '';
  let regionStart = Infinity;
  let regionEnd = -Infinity;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const values = line.split(',').map((v) => cleanCsvValue(v));
    if (values.length < headers.length) continue;
    const id = parseInt(values[colIdx(idCol)], 10);
    const sampleid = parseInt(values[colIdx('sampleid')], 10);
    const sv = parseInt(values[colIdx('start_value')], 10);
    const ev = parseInt(values[colIdx('end_value')], 10);
    if (isNaN(id) || isNaN(sampleid) || isNaN(sv) || isNaN(ev)) continue;
    sampleIdSet.add(sampleid);
    beadsPerSample.set(sampleid, (beadsPerSample.get(sampleid) || 0) + 1);
    if (!cellLine) cellLine = cleanCsvValue(values[colIdx('cell_line')]);
    if (!chrId) chrId = cleanCsvValue(values[colIdx('chrid')]);
    if (sv < regionStart) regionStart = sv;
    if (ev > regionEnd) regionEnd = ev;
    rows.push({
      id,
      cell_line: cleanCsvValue(values[colIdx('cell_line')]),
      chrid: cleanCsvValue(values[colIdx('chrid')]),
      sampleid,
      start_value: sv,
      end_value: ev,
      x: parseFloat(values[colIdx('x')]) || 0,
      y: parseFloat(values[colIdx('y')]) || 0,
      z: parseFloat(values[colIdx('z')]) || 0,
    });
  }

  if (rows.length === 0) {
    return {
      rows: [],
      cellLine: '',
      chrId: '',
      startValue: 0,
      endValue: 0,
      sampleIds: [],
      resolution: 0,
      error: 'No valid data rows found',
    };
  }

  const startValue = regionStart;
  const endValue = regionEnd;
  const regionLen = endValue - startValue;
  const sampleIds = Array.from(sampleIdSet).sort((a, b) => a - b);
  const beadsPerSampleList = sampleIds.map((sid) => beadsPerSample.get(sid) || 0);
  const minBeads = Math.min(...beadsPerSampleList);
  const maxBeads = Math.max(...beadsPerSampleList);
  if (minBeads === 0) {
    return {
      rows: [],
      cellLine: '',
      chrId: '',
      startValue: 0,
      endValue: 0,
      sampleIds: [],
      resolution: 0,
      error: 'Some samples have no beads',
    };
  }
  const resolution = Math.round(regionLen / minBeads);
  if (maxBeads !== minBeads) {
    const resMax = Math.round(regionLen / maxBeads);
    if (resMax !== resolution) {
      return {
        rows: [],
        cellLine: '',
        chrId: '',
        startValue: 0,
        endValue: 0,
        sampleIds: [],
        resolution: 0,
        error: `Inconsistent beads per sample (${minBeads}-${maxBeads}). Cannot infer resolution.`,
      };
    }
  }

  return {
    rows,
    cellLine,
    chrId,
    startValue,
    endValue,
    sampleIds,
    resolution,
  };
}

function UploadModal({ open, onClose, navigateOnSuccess = true }: UploadModalProps) {
  const navigate = useNavigate();
  const { startLoading, updateProgress, finishLoading } = useLoading();
  const [form] = Form.useForm();
  const [positionFile, setPositionFile] = useState<File | null>(null);
  const [positionCsvText, setPositionCsvText] = useState<string>('');
  const [parsedMeta, setParsedMeta] = useState<{
    cellLine: string;
    chrId: string;
    startValue: number;
    endValue: number;
    sampleIds: number[];
    resolution: number;
    error?: string;
  } | null>(null);
  const [bigwigFiles, setBigwigFiles] = useState<Array<{
    file?: File;
    name: string;
    loading?: boolean;
    progress?: number;
    data?: number[];
    raw?: number[];
  }>>([]);
  const [chromHMMFile, setChromHMMFile] = useState<File | null>(null);
  const [distanceMatrixFile, setDistanceMatrixFile] = useState<File | null>(null);
  const [hicCsvFile, setHicCsvFile] = useState<File | null>(null);
  const [hicParsedData, setHicParsedData] = useState<ParsedHicRow[] | null>(null);
  const [selectedSampleId, setSelectedSampleId] = useState<number | null>(null);
  const [beadDiameterText, setBeadDiameterText] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [csvLoading, setCsvLoading] = useState(false);
  const [chromHMMLoading, setChromHMMLoading] = useState(false);
  const [npzLoading, setNpzLoading] = useState(false);
  const [hicCsvLoading, setHicCsvLoading] = useState(false);

  const handleHicCsvChange = (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      message.error('Hi-C file must be .csv');
      return;
    }
    setHicCsvFile(file);
    setHicCsvLoading(true);
    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      const parsed = parseAndValidateHicCsv(text);
      if (parsed.error) {
        message.error(`Hi-C CSV: ${parsed.error}`);
        setHicParsedData(null);
      } else {
        setHicParsedData(parsed.rows);
      }
      setHicCsvLoading(false);
    };
    reader.onerror = () => {
      setHicCsvLoading(false);
      message.error('Failed to read Hi-C CSV file');
    };
    reader.readAsText(file);
    return false;
  };

  const handlePositionFileChange = (file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      message.error('Position file must be .csv');
      return;
    }
    setPositionFile(file);
    setCsvLoading(true);
    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result as string;
      setPositionCsvText(text);
      const parsed = parseAndValidatePositionCsv(text);
      if (parsed.error) {
        setParsedMeta({ ...parsed, error: parsed.error });
      } else {
        setParsedMeta({
          cellLine: parsed.cellLine,
          chrId: parsed.chrId,
          startValue: parsed.startValue,
          endValue: parsed.endValue,
          sampleIds: parsed.sampleIds,
          resolution: parsed.resolution,
        });
        setSelectedSampleId(parsed.sampleIds[0] ?? null);
      }
      setCsvLoading(false);
    };
    reader.onerror = () => {
      setCsvLoading(false);
      message.error('Failed to read CSV file');
    };
    reader.readAsText(file);
    return false; // Prevent auto upload
  };

  const beadDiameter = Number(beadDiameterText);
  const beadDiameterValid =
    beadDiameterText.trim() !== '' && Number.isFinite(beadDiameter) && beadDiameter > 0;
  // τ = 80 + bead diameter (see enhancer_process.ipynb)
  const regulationThreshold = 80 + beadDiameter;

  const handleSubmit = async () => {
    if (!positionFile || !positionCsvText || !parsedMeta || parsedMeta.error) {
      message.error('Please upload a valid 3D position CSV file.');
      return;
    }
    if (!beadDiameterValid) {
      message.error('Please enter a valid bead diameter (a positive number).');
      return;
    }
    const resolution = parsedMeta.resolution;
    const { cellLine, chrId, startValue, endValue, sampleIds } = parsedMeta;

    setSubmitting(true);
    startLoading();
    updateProgress(0, 'Processing tracks...');
    let storedSessionId: string | null = null;
    try {
      const tracks: UploadedTrack[] = [];
      const validBigwigs = bigwigFiles.filter((t) => Boolean(t.file));
      const trackProgressBase = 5;
      const trackProgressSpan = 30;
      for (let i = 0; i < validBigwigs.length; i++) {
        const t = validBigwigs[i];
        const name = (t.name?.trim() || t.file?.name || `Track ${i + 1}`).trim();
        const pct = trackProgressBase + (trackProgressSpan * (i + 1)) / Math.max(validBigwigs.length, 1);
        updateProgress(Math.round(pct), `Processing track: ${name}`);
        if (t.data && t.file) {
          tracks.push({ name, blob: t.file, data: t.data, raw: t.raw ?? t.data });
        } else {
          const result = await apiClient.processTrackFile({
            chrId,
            start_value: startValue,
            end_value: endValue,
            track_name: name,
            resolution,
            normalize: true,
            file: t.file!,
          });
          const trackData = result.tracks[name];
          if (trackData?.data) {
            tracks.push({ name, blob: t.file!, data: trackData.data, raw: trackData.data });
          }
        }
      }

      updateProgress(40, 'Processing ChromHMM...');
      let chromHMMProcessedCsv: string | null = null;
      if (chromHMMFile) {
        try {
          const chromResult = await apiClient.processChromHMMFile({
            chrId,
            start_value: startValue,
            end_value: endValue,
            resolution,
            file: chromHMMFile,
          });
          chromHMMProcessedCsv = chromResult.csv;
        } catch (err) {
          message.error(`ChromHMM processing failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
        }
      }

      updateProgress(55, 'Storing data...');
      const sessionId = generateSessionId();
      const session: UploadSession = {
        sessionId,
        timestamp: Date.now(),
        positionCsvText,
        resolution,
        cellLine,
        chrId,
        startValue,
        endValue,
        sampleIds,
        selectedSampleId: selectedSampleId ?? sampleIds[0],
        regulationThreshold,
        tracks,
        chromHMMProcessedCsv,
        distanceMatrixBlob: distanceMatrixFile ? distanceMatrixFile : null,
        hicData: hicParsedData && hicParsedData.length > 0 ? hicParsedData.map((r) => ({ ibp: r.ibp, jbp: r.jbp, fq: r.fq, fdr: r.fdr, rawc: r.rawc })) : null,
      };
      await storeUploadSession(session);
      storedSessionId = sessionId;

      updateProgress(62, navigateOnSuccess ? 'Opening viewer...' : 'Done');
      onClose();
      if (navigateOnSuccess) {
        const searchParams = new URLSearchParams({
          sessionId,
          cellLine,
          chrId,
          startValue: startValue.toString(),
          endValue: endValue.toString(),
          sampleId: (selectedSampleId ?? sampleIds[0]).toString(),
          resolution: resolution.toString(),
        });
        navigate(`/viewer?${searchParams.toString()}`);
      }
    } catch (err) {
      console.error('Upload error:', err);
      message.error(`Upload failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
      finishLoading();
      if (storedSessionId) {
        try {
          await deleteUploadSession(storedSessionId);
        } catch {
          // ignore cleanup errors
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const addBigwigTrack = () => {
    setBigwigFiles((prev) => [...prev, { name: '' }]);
  };

  const removeBigwigTrack = (index: number) => {
    setBigwigFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const updateBigwigTrack = (index: number, field: string, value: unknown) => {
    setBigwigFiles((prev) =>
      prev.map((t, i) => (i === index ? { ...t, [field]: value } : t))
    );
  };

  const processTrackAtIndex = async (index: number, file: File, trackName: string) => {
    if (!parsedMeta || parsedMeta.error) return;
    setBigwigFiles((prev) =>
      prev.map((item, i) => (i === index ? { ...item, loading: true, progress: 0 } : item))
    );
    try {
      const result = await apiClient.processTrackFile({
        chrId: parsedMeta.chrId,
        start_value: parsedMeta.startValue,
        end_value: parsedMeta.endValue,
        track_name: trackName,
        resolution: parsedMeta.resolution,
        normalize: true,
        file,
      });
      const trackData = result.tracks[trackName];
      if (trackData?.data) {
        setBigwigFiles((prev) =>
          prev.map((item, i) =>
            i === index
              ? { ...item, loading: false, progress: 100, data: trackData.data, raw: trackData.data }
              : item
          )
        );
      } else {
        throw new Error('No track data returned');
      }
    } catch (err) {
      message.error(`Track "${trackName}" failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
      setBigwigFiles((prev) =>
        prev.map((item, i) => (i === index ? { ...item, loading: false, progress: 0 } : item))
      );
    }
  };

  useEffect(() => {
    if (!parsedMeta || parsedMeta.error) return;
    bigwigFiles.forEach((t, i) => {
      if (t.file && !t.data && !t.loading) {
        const name = t.name?.trim() || t.file.name || `Track ${i + 1}`;
        processTrackAtIndex(i, t.file, name);
      }
    });
  }, [parsedMeta?.chrId, parsedMeta?.startValue, bigwigFiles.map((x) => !!x.file).join('-')]);

  const tracksWithFiles = bigwigFiles.filter((t) => t.file);
  const allTracksReady = tracksWithFiles.every((t) => t.data);
  const hasLoadingTracks = tracksWithFiles.some((t) => t.loading);

  const canSubmit =
    positionFile &&
    positionCsvText &&
    parsedMeta &&
    !parsedMeta.error &&
    parsedMeta.resolution > 0 &&
    beadDiameterValid &&
    !csvLoading &&
    !chromHMMLoading &&
    !npzLoading &&
    !hicCsvLoading &&
    allTracksReady &&
    !hasLoadingTracks;

  const uploadModalTheme = {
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

  return (
    <ConfigProvider theme={uploadModalTheme}>
      {open && (
        <style>{`
          .upload-sample-select-wrap .ant-select-selector,
          .upload-sample-select-wrap .ant-select .ant-select-selector,
          .upload-sample-select-wrap .rc-select-selector,
          .upload-sample-select-wrap .rc-select .rc-select-selector {
            border-color: rgba(100, 116, 139, 0.6) !important;
            background-color: rgba(55, 65, 81, 0.9) !important;
            color: rgba(255, 255, 255, 0.85) !important;
            box-shadow: none !important;
            outline: none !important;
          }
          .upload-sample-select-wrap .ant-select-focused .ant-select-selector,
          .upload-sample-select-wrap .ant-select-focused .rc-select-selector,
          .upload-sample-select-wrap .ant-select-open .ant-select-selector,
          .upload-sample-select-wrap .ant-select-open .rc-select-selector {
            box-shadow: none !important;
            outline: none !important;
          }
          .upload-sample-select-wrap .ant-select-selection-placeholder,
          .upload-sample-select-wrap .rc-select-selection-placeholder,
          .upload-sample-select-wrap [class*="placeholder"] {
            color: rgba(255, 255, 255, 0.45) !important;
          }
          .upload-sample-select-wrap .ant-select-disabled .ant-select-selector,
          .upload-sample-select-wrap .ant-select-disabled .rc-select-selector {
            border-color: rgba(100, 116, 139, 0.35) !important;
            background-color: rgba(50, 60, 80, 0.6) !important;
          }
          .upload-sample-select-wrap .ant-select-disabled .ant-select-selection-placeholder,
          .upload-sample-select-wrap .ant-select-disabled [class*="placeholder"] {
            color: rgba(255, 255, 255, 0.35) !important;
          }
          .upload-sample-select-wrap .ant-select-suffix,
          .upload-sample-select-wrap .ant-select-arrow,
          .upload-sample-select-wrap .rc-select-arrow {
            color: rgba(255, 255, 255, 0.45) !important;
          }
          .upload-sample-select-wrap .ant-select-disabled .ant-select-suffix,
          .upload-sample-select-wrap .ant-select-disabled .ant-select-arrow {
            color: rgba(255, 255, 255, 0.35) !important;
          }
          .upload-sample-select-dropdown.ant-select-dropdown {
            background: rgba(45, 55, 72, 0.98) !important;
          }
          .upload-sample-select-dropdown .ant-select-item,
          .upload-sample-select-dropdown .rc-virtual-list-holder-inner .ant-select-item {
            color: rgba(255, 255, 255, 0.85) !important;
          }
          .upload-sample-select-dropdown .ant-select-item-option-active,
          .upload-sample-select-dropdown .ant-select-item-option-selected {
            background: rgba(96, 165, 180, 0.25) !important;
            color: rgba(255, 255, 255, 0.95) !important;
          }
        `}</style>
      )}
      <Modal
        title="Upload Data"
        open={open}
        onCancel={submitting ? () => {} : onClose}
        closable={!submitting}
        mask={false}
        width={580}
        footer={null}
        destroyOnHidden
        className="upload-modal"
        styles={{
          wrapper: { backgroundColor: 'transparent' },
          header: { backgroundColor: 'rgba(30, 41, 59, 0.92)', color: 'rgba(255, 255, 255, 0.9)', paddingBottom: 10, borderBottom: '1px solid rgba(100, 116, 139, 0.3)' },
          body: { maxHeight: '70vh', overflowY: 'auto', overflowX: 'hidden', backgroundColor: 'rgba(30, 41, 59, 0.92)', color: 'rgba(255, 255, 255, 0.85)' },
        }}
      >
        <Form form={form} layout="vertical">
        {/* 1. Required: 3D Position CSV */}
        <Form.Item
          label={
            <span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>
              3D Position CSV
            </span>
          }
          required
        >
          <Upload.Dragger
            beforeUpload={(file) => handlePositionFileChange(file)}
            maxCount={1}
            accept=".csv"
            showUploadList={false}
            style={{ borderColor: 'rgba(100, 116, 139, 0.6)', background: 'rgba(30, 41, 59, 0.5)' }}
          >
            <p className="ant-upload-drag-icon">
              <UploadOutlined style={{ fontSize: 32, color: 'rgba(96, 165, 180, 0.85)' }} />
            </p>
            <p className="ant-upload-text" style={{ color: 'rgba(255, 255, 255, 0.42)' }}>Click or drag .csv file here</p>
            <p className="ant-upload-hint" style={{ color: 'rgba(255, 255, 255, 0.5)' }}>
              Columns: id, cell_line, chrid, sampleid, start_value, end_value, x, y, z
            </p>
          </Upload.Dragger>
          {positionFile && (
            <div style={{ marginTop: 8 }}>
              {csvLoading ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <LoadingOutlined spin style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
                  <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>Loading {positionFile.name}...</Text>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CheckCircleOutlined style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14, flexShrink: 0 }} />
                    <Text style={{ color: 'rgba(255, 255, 255, 0.85)' }}>{positionFile.name}</Text>
                    {parsedMeta?.error && (
                      <Text style={{ color: '#ff6b6b', marginLeft: 0 }}>— {parsedMeta.error}</Text>
                    )}
                  </div>
                  {parsedMeta && !parsedMeta.error && (
                    <div style={{ fontSize: 11, color: 'rgba(255, 255, 255, 0.45)', paddingLeft: 22 }}>
                      {parsedMeta.sampleIds.length} sample(s), resolution={parsedMeta.resolution}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Form.Item>

        {/* Required: bead diameter; regulation distance threshold τ = 80 + diameter */}
        <Form.Item
          label={
            <span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>
              Bead Diameter (nm)
            </span>
          }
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

        {/* 2. Sample selection - always visible, disabled until CSV with samples */}
        <Form.Item label={<span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>Select sample to view</span>}>
          <div className="upload-sample-select-wrap">
            <Select
              className="upload-sample-select"
              popupClassName="upload-sample-select-dropdown"
              style={{ width: '100%' }}
              suffixIcon={<DownOutlined style={{ color: 'rgba(255, 255, 255, 0.45)' }} />}
              value={parsedMeta?.sampleIds?.length ? (selectedSampleId ?? parsedMeta.sampleIds[0]) : undefined}
              onChange={(v) => setSelectedSampleId(v)}
              disabled={!parsedMeta || !!parsedMeta.error || (parsedMeta.sampleIds?.length ?? 0) < 1}
              placeholder={!parsedMeta || (parsedMeta.sampleIds?.length ?? 0) < 1 ? 'Upload position CSV first' : undefined}
              options={
                parsedMeta?.sampleIds?.length
                  ? parsedMeta.sampleIds.map((id) => ({ label: `Sample ${id}`, value: id }))
                  : []
              }
            />
          </div>
        </Form.Item>

        {/* 3. Optional: bigWig Tracks */}
        <Form.Item label={<span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>Tracks</span>}>
          {bigwigFiles.map((t, i) => (
            <Space key={i} style={{ marginBottom: 8, display: 'flex', alignItems: 'center', width: '100%' }}>
              <Upload
                beforeUpload={(file) => {
                  const currentName = (bigwigFiles[i]?.name?.trim() || t.name?.trim()) || file.name;
                  const willProcess = !!parsedMeta && !parsedMeta.error;
                  setBigwigFiles((prev) =>
                    prev.map((item, j) =>
                      j === i
                        ? { ...item, file, name: item.name?.trim() || file.name, loading: willProcess }
                        : item
                    )
                  );
                  if (willProcess) {
                    processTrackAtIndex(i, file, currentName);
                  }
                  return false; // Always accept file; processing happens when CSV is available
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
                value={t.name}
                onChange={(e) => updateBigwigTrack(i, 'name', e.target.value)}
                style={{ width: 180, height: 32 }}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {t.file && (
                  <>
                    {t.loading ? (
                      <LoadingOutlined spin style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
                    ) : t.data ? (
                      <CheckCircleOutlined style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
                    ) : (
                      <ClockCircleOutlined
                        style={{ color: 'rgba(255, 255, 255, 0.45)', fontSize: 14 }}
                        title="Upload position CSV to process"
                      />
                    )}
                  </>
                )}
                <Button
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() => removeBigwigTrack(i)}
                  style={{ height: 32, minWidth: 32, padding: 0, color: 'rgba(255, 255, 255, 0.5)' }}
                  className="upload-delete-track-btn"
                />
              </div>
            </Space>
          ))}
          <Button type="dashed" onClick={addBigwigTrack} icon={<PlusOutlined />} block>
            Add track
          </Button>
        </Form.Item>

        {/* 4. Optional: ChromHMM bigBed */}
        <Form.Item label={<span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>ChromHMM bigBed</span>}>
          <Upload.Dragger
            beforeUpload={(file) => {
              if (file.name.toLowerCase().endsWith('.bigbed') || file.name.toLowerCase().endsWith('.bb')) {
                setChromHMMLoading(true);
                setChromHMMFile(file);
                setTimeout(() => setChromHMMLoading(false), 400);
              } else {
                message.error('ChromHMM file must be .bigBed or .bb');
              }
              return false;
            }}
            maxCount={1}
            accept=".bigBed,.bb"
            showUploadList={false}
            style={{ borderColor: 'rgba(100, 116, 139, 0.6)', background: 'rgba(30, 41, 59, 0.5)' }}
          >
            <p className="ant-upload-text" style={{ color: 'rgba(255, 255, 255, 0.42)' }}>Click or drag .bigBed file here</p>
          </Upload.Dragger>
          {chromHMMFile && (
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              {chromHMMLoading ? (
                <LoadingOutlined spin style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
              ) : (
                <CheckCircleOutlined style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
              )}
              <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>{chromHMMFile.name}</Text>
            </div>
          )}
        </Form.Item>

        {/* 5. Optional: Distance Matrix (NPZ) - for Enhancer Bins & Filter Combination */}
        <Form.Item
          label={
            <span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>
              Distance Matrix
            </span>
          }
        >
          <Upload.Dragger
            beforeUpload={(file) => {
              if (file.name.toLowerCase().endsWith('.npz')) {
                setNpzLoading(true);
                setDistanceMatrixFile(file);
                setTimeout(() => setNpzLoading(false), 400);
              } else {
                message.error('Distance matrix must be .npz format');
              }
              return false;
            }}
            maxCount={1}
            accept=".npz"
            showUploadList={false}
            style={{ borderColor: 'rgba(100, 116, 139, 0.6)', background: 'rgba(30, 41, 59, 0.5)' }}
          >
            <p className="ant-upload-text" style={{ color: 'rgba(255, 255, 255, 0.42)' }}>Click or drag .npz file here</p>
          </Upload.Dragger>
          {distanceMatrixFile && (
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              {npzLoading ? (
                <LoadingOutlined spin style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
              ) : (
                <CheckCircleOutlined style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
              )}
              <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>{distanceMatrixFile.name}</Text>
            </div>
          )}
        </Form.Item>

        {/* 6. Optional: Hi-C CSV - controls heatmap below diagonal */}
        <Form.Item
          label={
            <span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>
              Hi-C
            </span>
          }
        >
          <Upload.Dragger
            beforeUpload={(file) => handleHicCsvChange(file)}
            maxCount={1}
            accept=".csv"
            showUploadList={false}
            style={{ borderColor: 'rgba(100, 116, 139, 0.6)', background: 'rgba(30, 41, 59, 0.5)' }}
          >
            <p className="ant-upload-text" style={{ color: 'rgba(255, 255, 255, 0.42)' }}>Click or drag .csv file here</p>
          </Upload.Dragger>
          {hicCsvFile && (
            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              {hicCsvLoading ? (
                <>
                  <LoadingOutlined spin style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
                  <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>Loading {hicCsvFile.name}...</Text>
                </>
              ) : (
                <>
                  <CheckCircleOutlined style={{ color: 'rgba(96, 165, 180, 0.85)', fontSize: 14 }} />
                  <Text style={{ color: 'rgba(255, 255, 255, 0.65)' }}>{hicCsvFile.name}</Text>
                  {hicParsedData && (
                    <Text style={{ fontSize: 11, color: 'rgba(255, 255, 255, 0.45)' }}>({hicParsedData.length} rows)</Text>
                  )}
                </>
              )}
            </div>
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
            title={
              !canSubmit && !beadDiameterValid
                ? 'Please enter the bead diameter'
                : !canSubmit && hasLoadingTracks
                ? 'Please wait for all tracks to finish loading'
                : !canSubmit && tracksWithFiles.length > 0 && !allTracksReady
                  ? 'Please wait for track processing to complete'
                  : undefined
            }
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
