import type { ImagePasteEditor, Position } from './image-paste';
import { hasFilePayload, immediateImageFiles, readDroppedImageFiles, type ImageTransfer } from './image-transfer';
export interface ImageDropEditor extends ImagePasteEditor {
  coordsChar(point: {left: number; top: number}, mode: 'window'): Position;
  setSelection(from: Position, to: Position): void;
  focus(): void;
}
export interface ImageDropEvent {
  dataTransfer: ImageTransfer | null;
  clientX: number; clientY: number;
  preventDefault(): void;
  stopPropagation(): void;
}
interface Options {
  getEditor(): ImageDropEditor | null;
  enqueue(files: File[], editor: ImagePasteEditor, range: {from: Position; to: Position}): boolean;
  beginRead(): () => void;
  onHighlight(active: boolean): void;
  onError(message: string): void;
}
// Called during the native event: file promises are requested before the drag
// data store becomes protected, and the insertion point is tracked while waiting.
export function createImageDropController(options: Options) {
  const error = (message: string) => { try { options.onError(message); } catch { /* UI only */ } };
  const leave = () => options.onHighlight(false);
  return {
    leave,
    dragOver(event: ImageDropEvent): boolean {
      if (!options.getEditor() || !hasFilePayload(event.dataTransfer)) return false;
      event.preventDefault(); event.stopPropagation(); options.onHighlight(true);
      return true;
    },
    async drop(event: ImageDropEvent): Promise<void> {
      const cm = options.getEditor();
      if (!cm || !event.dataTransfer || !hasFilePayload(event.dataTransfer)) return;
      event.preventDefault(); event.stopPropagation(); leave();
      let mark: ReturnType<ImagePasteEditor['setBookmark']> | undefined;
      let finishRead = () => {};
      try {
        const point = cm.coordsChar({left: event.clientX, top: event.clientY}, 'window');
        if (!Number.isInteger(point.line) || !Number.isInteger(point.ch) || point.line < 0 || point.ch < 0) throw new Error('drop-position');
        cm.setSelection(point, point);
        cm.focus();
        mark = cm.setBookmark(point, {insertLeft: false});
        let files = immediateImageFiles(event.dataTransfer);
        if (!files.length) {
          finishRead = options.beginRead();
          files = await readDroppedImageFiles(event.dataTransfer);
        }
        if (!files.length) { error('이미지 파일을 읽지 못했습니다. 다른 파일은 티스토리 기본모드에서 첨부해 주세요.'); return; }
        const position = mark.find();
        if (options.getEditor() !== cm || !position) { error('이미지를 놓은 편집 위치가 바뀌어 삽입을 취소했습니다.'); return; }
        // Close native preparation bookkeeping before the actual uploader starts,
        // preserving its first-image thumbnail behavior and balanced counters.
        finishRead(); finishRead = () => {};
        options.enqueue(files, cm, {from: position, to: position});
      } catch { error('드래그한 이미지를 읽거나 업로드에 연결하지 못했습니다. 다시 시도해 주세요.'); }
      finally { finishRead(); mark?.clear(); }
    },
  };
}
