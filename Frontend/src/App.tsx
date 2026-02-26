import './App.css'
import { BrowserRouter, Routes, Route, useSearchParams } from 'react-router-dom'
import HomePage from './pages/HomePage'
import ChromosomeViewer3D from './components/ChromosomeViewer3D'
import { LoadingProvider } from './contexts/LoadingContext'

// Default values for example data
const DEFAULT_EXAMPLE_DATA = {
  cellLine: 'Calu3',
  chrId: 'chr8',
  startValue: 127200000,
  endValue: 127750000,
  sampleId: 1422,
}

function ViewerPage() {
  const [searchParams] = useSearchParams()

  const sessionId = searchParams.get('sessionId')
  const resolution = parseInt(searchParams.get('resolution') || '', 10) || 5000
  const cellLine = searchParams.get('cellLine') || DEFAULT_EXAMPLE_DATA.cellLine
  const chrId = searchParams.get('chrId') || DEFAULT_EXAMPLE_DATA.chrId
  const startValue = parseInt(searchParams.get('startValue') || '', 10) || DEFAULT_EXAMPLE_DATA.startValue
  const endValue = parseInt(searchParams.get('endValue') || '', 10) || DEFAULT_EXAMPLE_DATA.endValue
  const sampleId = parseInt(searchParams.get('sampleId') || '', 10) || DEFAULT_EXAMPLE_DATA.sampleId

  const trackNames = sessionId
    ? undefined // Will be derived from upload session
    : ['DNase', 'H3K27ac', 'H3K4me1', 'H3K4me3', 'H3K27me3']

  return (
    <div style={{ width: '100vw', height: '100vh', margin: 0, padding: 0, overflow: 'hidden' }}>
      <ChromosomeViewer3D
        sessionId={sessionId ?? undefined}
        resolution={sessionId ? resolution : undefined}
        cellLine={cellLine}
        chrId={chrId}
        startValue={startValue}
        endValue={endValue}
        sampleId={sampleId}
        trackNames={trackNames}
        normalize={true}
      />
    </div>
  )
}

function App() {
  return (
    <LoadingProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/viewer" element={<ViewerPage />} />
        </Routes>
      </BrowserRouter>
    </LoadingProvider>
  )
}

export default App
