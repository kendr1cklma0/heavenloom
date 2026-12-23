import FrameView from './FrameView';
import { createHeavenloomCanvas } from './HeavenloomCanvas.tsx';

export type { HeavenloomCanvasProps } from './HeavenloomCanvas.tsx';
/** Metro picks the platform view through its file extension. */
export const HeavenloomCanvas = createHeavenloomCanvas(FrameView);
