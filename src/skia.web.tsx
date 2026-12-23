import FrameView from './FrameView.web.tsx';
import { createHeavenloomCanvas } from './HeavenloomCanvas.tsx';

export type { HeavenloomCanvasProps } from './HeavenloomCanvas.tsx';
/** Entry for web bundlers that do not resolve platform file extensions. */
export const HeavenloomCanvas = createHeavenloomCanvas(FrameView);
