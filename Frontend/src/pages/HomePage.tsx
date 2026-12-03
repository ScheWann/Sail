import { useState } from 'react';
import { Button, Dropdown, Typography, message } from 'antd';
import type { MenuProps } from 'antd';
import { useNavigate } from 'react-router-dom';
import { DatabaseOutlined, UploadOutlined } from '@ant-design/icons';
import { useLoading } from '../contexts/LoadingContext';
import {
  EXAMPLE_DATASETS,
  GENE_LIST_PATH,
  exampleDataPaths,
  exampleLabel,
  type DatasetParams,
} from '../utils/exampleData';
import UploadModal from '../components/UploadModal';

const { Title, Text } = Typography;

/** Progress per prefetched file; the viewer continues from where the prefetch stops. */
const PREFETCH_PROGRESS_STEP = 17;

const HomePage = () => {
  const navigate = useNavigate();
  const { startLoading, updateProgress, finishLoading } = useLoading();
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  const openExample = async (dataset: DatasetParams) => {
    startLoading();
    try {
      const paths = exampleDataPaths(dataset);
      const files = [
        { label: '3D structure data', path: paths.position },
        { label: 'tracks data', path: paths.tracks },
        { label: 'ChromHMM data', path: paths.chromHMM },
        { label: 'gene annotations', path: GENE_LIST_PATH },
      ];
      for (const [index, { label, path }] of files.entries()) {
        updateProgress(index * PREFETCH_PROGRESS_STEP, `Loading ${label}...`);
        const response = await fetch(path);
        if (!response.ok) throw new Error(`Failed to load ${label}`);
      }
      updateProgress(files.length * PREFETCH_PROGRESS_STEP, 'Initializing 3D viewer...');

      const searchParams = new URLSearchParams({
        cellLine: dataset.cellLine,
        chrId: dataset.chrId,
        startValue: dataset.startValue.toString(),
        endValue: dataset.endValue.toString(),
        sampleId: dataset.sampleId.toString(),
      });
      navigate(`/viewer?${searchParams}`);
    } catch (error) {
      console.error('Error loading data:', error);
      message.error(`Failed to load data: ${error instanceof Error ? error.message : 'Unknown error'}`);
      finishLoading();
    }
  };

  const items: MenuProps['items'] = EXAMPLE_DATASETS.map((dataset) => ({
    key: exampleLabel(dataset),
    label: (
      <span style={{ padding: '4px 8px', display: 'block', color: 'rgba(255, 255, 255, 0.85)' }}>
        {exampleLabel(dataset)}
      </span>
    ),
    onClick: () => openExample(dataset),
  }));

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        background: '#0a1929',
        overflow: 'hidden',
      }}
    >
      <div style={{ textAlign: 'center', marginBottom: '50px' }}>
        <Title
          level={1}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            fontSize: '42px',
            fontWeight: 600,
            color: '#fff',
            marginBottom: '16px',
            letterSpacing: '-0.5px',
          }}
        >
          <img
            src={`${import.meta.env.BASE_URL}Images/Sail_with_text_without_background_cropped.png`}
            alt="Sail logo"
            style={{
              width: '250px',
              height: '250px',
              objectFit: 'contain',
            }}
          />
        </Title>
        <Text
          style={{
            fontSize: '15px',
            color: 'rgba(255, 255, 255, 0.65)',
            display: 'block',
            maxWidth: '400px',
            lineHeight: 1.6,
          }}
        >
          Interactive Visual Analytics for Multi-Omics 3D Chromatin
        </Text>
      </div>

      <div
        style={{
          background: 'rgba(30, 41, 59, 0.95)',
          borderRadius: '12px',
          padding: '48px 56px',
          border: '1px solid rgba(100, 116, 139, 0.5)',
        }}
      >
        <Text
          style={{
            fontSize: '13px',
            color: 'rgba(255, 255, 255, 0.5)',
            textTransform: 'uppercase',
            letterSpacing: '1.5px',
            display: 'block',
            marginBottom: '24px',
            textAlign: 'center',
          }}
        >
          Get Started
        </Text>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <Dropdown
            menu={{
              items,
              style: {
                width: '400px',
                minWidth: '400px',
                maxWidth: '400px',
                padding: 0,
              },
            }}
            trigger={['hover']}
            placement="bottom"
            styles={{
              root: {
                width: '400px',
                padding: 0,
              },
            }}
          >
            <Button
              size="large"
              icon={<DatabaseOutlined />}
              style={{
                width: '400px',
                height: '50px',
                fontSize: '15px',
                fontWeight: 500,
                background: 'rgba(0, 217, 255, 0.2)',
                color: '#00d9ff',
                border: '1px solid rgba(0, 217, 255, 0.5)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
              }}
            >
              Example Data
            </Button>
          </Dropdown>

          <Button
            size="large"
            icon={<UploadOutlined />}
            onClick={() => setUploadModalOpen(true)}
            style={{
              width: '400px',
              height: '50px',
              fontSize: '15px',
              fontWeight: 500,
              background: 'transparent',
              color: 'rgba(255, 255, 255, 0.85)',
              border: '1px solid rgba(100, 116, 139, 0.6)',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            Upload
          </Button>
        </div>
      </div>

      <UploadModal open={uploadModalOpen} onClose={() => setUploadModalOpen(false)} />

      <Text
        style={{
          fontSize: '13px',
          color: 'rgba(255, 255, 255, 0.4)',
          marginTop: '15px',
        }}
      >
        Hover over "Example Data" to explore sample datasets
      </Text>
    </div>
  );
};

export default HomePage;
