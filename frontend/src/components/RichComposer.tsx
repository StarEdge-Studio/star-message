import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  inspectSlashTrigger,
  parseQFaceSegments,
  replaceTrailingExactSlash,
  type QFaceDef,
} from '../qface/registry';

export interface RichComposerHandle {
  focus: () => void;
  clear: () => void;
  insertQFace: (face: QFaceDef) => void;
  getSerializedText: () => string;
  isEditorTarget: (target: EventTarget | null) => boolean;
}

interface RichComposerProps {
  disabled: boolean;
  placeholder: string;
  onHasContentChange: (hasContent: boolean) => void;
  onSubmit: (serializedText: string) => void;
  onPasteFiles: (files: File[]) => void;
  onEscape?: () => void;
}

interface SlashMenuState {
  query: string;
  tokenLen: number;
  matches: QFaceDef[];
  selectedIdx: number;
}

function createQFaceImg(face: QFaceDef): HTMLImageElement {
  const img = document.createElement('img');
  img.src = face.url;
  img.alt = `[${face.name}]`;
  img.title = `${face.name} (/${face.code})`;
  img.className = 'qface-inline';
  img.dataset.qface = String(face.id);
  img.draggable = false;
  return img;
}

function serializeNodes(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? '').replace(/\u200B/g, '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  if (el.tagName === 'IMG' && el.dataset.qface) {
    return `[qf:${el.dataset.qface}]`;
  }
  if (el.tagName === 'BR') {
    return '\n';
  }

  let out = '';
  const children = Array.from(el.childNodes);
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const isBlock =
      child.nodeType === Node.ELEMENT_NODE &&
      ((child as HTMLElement).tagName === 'DIV' || (child as HTMLElement).tagName === 'P');
    if (isBlock && i > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
    out += serializeNodes(child);
  }
  return out;
}

function isDesktopFinePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

export const RichComposer = forwardRef<RichComposerHandle, RichComposerProps>(
  ({ disabled, placeholder, onHasContentChange, onSubmit, onPasteFiles, onEscape }, ref) => {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const composingRef = useRef(false);
    const savedRangeRef = useRef<Range | null>(null);
    const [slashMenu, setSlashMenu] = useState<SlashMenuState | null>(null);

    const syncEmptyAndContent = useCallback(() => {
      const el = editorRef.current;
      if (!el) return;
      const serialized = serializeNodes(el);
      // Clean lone browser trailing <br> so CSS :empty::before placeholder shows cleanly.
      if (serialized.trim() === '' && el.querySelector('img') === null) {
        if (el.innerHTML !== '') {
          el.innerHTML = '';
        }
        onHasContentChange(false);
      } else {
        onHasContentChange(true);
      }
    }, [onHasContentChange]);

    const saveCurrentSelection = useCallback(() => {
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer)) {
        savedRangeRef.current = range.cloneRange();
      }
    }, []);

    const insertNodeAtCaret = useCallback(
      (face: QFaceDef, deletePrevChars = 0, trailingText = '') => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();

        const sel = window.getSelection();
        if (!sel) return;

        let range: Range | null = null;
        if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          range = sel.getRangeAt(0);
        } else if (savedRangeRef.current && el.contains(savedRangeRef.current.commonAncestorContainer)) {
          range = savedRangeRef.current.cloneRange();
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }

        if (deletePrevChars > 0 && range.startContainer.nodeType === Node.TEXT_NODE) {
          const textNode = range.startContainer as Text;
          const start = Math.max(0, range.startOffset - deletePrevChars);
          range.setStart(textNode, start);
        }

        range.deleteContents();
        const img = createQFaceImg(face);
        range.insertNode(img);

        // Position caret cleanly right after the inserted APNG (and optional trailing text).
        const nextRange = document.createRange();
        if (trailingText) {
          const trailNode = document.createTextNode(trailingText);
          img.after(trailNode);
          nextRange.setStart(trailNode, trailingText.length);
        } else {
          nextRange.setStartAfter(img);
        }
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRangeRef.current = nextRange.cloneRange();
        setSlashMenu(null);
        syncEmptyAndContent();
      },
      [syncEmptyAndContent],
    );

    const evaluateSlashAtCaret = useCallback(() => {
      if (!isDesktopFinePointer() || composingRef.current) {
        setSlashMenu(null);
        return;
      }
      const el = editorRef.current;
      const sel = window.getSelection();
      if (!el || !sel || sel.rangeCount === 0 || !sel.isCollapsed) {
        setSlashMenu(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) {
        setSlashMenu(null);
        return;
      }
      const textNode = range.startContainer as Text;
      const before = textNode.data.slice(0, range.startOffset);
      const res = inspectSlashTrigger(before);

      if (res.kind === 'replace') {
        insertNodeAtCaret(res.face, res.tokenLen, res.trailing);
      } else if (res.kind === 'suggest') {
        setSlashMenu((prev) => ({
          query: res.query,
          tokenLen: res.tokenLen,
          matches: res.matches,
          selectedIdx:
            prev && prev.query === res.query ? Math.min(prev.selectedIdx, res.matches.length - 1) : 0,
        }));
      } else {
        setSlashMenu(null);
      }
    }, [insertNodeAtCaret]);

    const commitSubmit = useCallback(() => {
      const el = editorRef.current;
      if (!el || disabled) return;
      let serialized = serializeNodes(el).replace(/\n+$/, '').trim();
      if (!serialized) return;
      if (isDesktopFinePointer()) {
        serialized = replaceTrailingExactSlash(serialized);
      }
      onSubmit(serialized);
    }, [disabled, onSubmit]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => editorRef.current?.focus(),
        clear: () => {
          if (editorRef.current) {
            editorRef.current.innerHTML = '';
          }
          savedRangeRef.current = null;
          setSlashMenu(null);
          onHasContentChange(false);
        },
        insertQFace: (face: QFaceDef) => {
          if (disabled) return;
          insertNodeAtCaret(face, 0, '');
        },
        getSerializedText: () => {
          const el = editorRef.current;
          if (!el) return '';
          let serialized = serializeNodes(el).replace(/\n+$/, '').trim();
          if (isDesktopFinePointer()) {
            serialized = replaceTrailingExactSlash(serialized);
          }
          return serialized;
        },
        isEditorTarget: (target: EventTarget | null) => {
          const el = editorRef.current;
          return !!el && target instanceof Node && el.contains(target);
        },
      }),
      [disabled, insertNodeAtCaret, onHasContentChange],
    );

    useEffect(() => {
      if (disabled) setSlashMenu(null);
    }, [disabled]);

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (composingRef.current || e.nativeEvent.isComposing) return;

      if (slashMenu && slashMenu.matches.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          setSlashMenu((prev) =>
            prev ? { ...prev, selectedIdx: (prev.selectedIdx + 1) % prev.matches.length } : null,
          );
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          setSlashMenu((prev) =>
            prev
              ? { ...prev, selectedIdx: (prev.selectedIdx - 1 + prev.matches.length) % prev.matches.length }
              : null,
          );
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          const chosen = slashMenu.matches[slashMenu.selectedIdx] ?? slashMenu.matches[0];
          if (chosen) {
            insertNodeAtCaret(chosen, slashMenu.tokenLen, '');
          }
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setSlashMenu(null);
          return;
        }
      }

      if (e.key === 'Escape') {
        onEscape?.();
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitSubmit();
      }
    };

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      const items = e.clipboardData?.items;
      if (items) {
        const files: File[] = [];
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind === 'file') {
            const f = items[i].getAsFile();
            if (f) files.push(f);
          }
        }
        if (files.length > 0) {
          e.preventDefault();
          onPasteFiles(files);
          return;
        }
      }

      // Plain-text paste only (strips arbitrary HTML styling; converts any [qf:id] tokens cleanly).
      const plain = e.clipboardData?.getData('text/plain');
      if (plain === undefined) return;
      e.preventDefault();

      const sel = window.getSelection();
      const el = editorRef.current;
      if (!sel || !el || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      range.deleteContents();

      const frag = document.createDocumentFragment();
      const segments = parseQFaceSegments(plain);
      let lastNode: Node | null = null;
      for (const seg of segments) {
        if (seg.type === 'qface') {
          lastNode = createQFaceImg(seg.face);
          frag.appendChild(lastNode);
        } else {
          lastNode = document.createTextNode(seg.value);
          frag.appendChild(lastNode);
        }
      }
      range.insertNode(frag);
      if (lastNode) {
        const nextRange = document.createRange();
        nextRange.setStartAfter(lastNode);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRangeRef.current = nextRange.cloneRange();
      }
      syncEmptyAndContent();
      evaluateSlashAtCaret();
    };

    return (
      <div className="composer-editor-slot">
        {slashMenu && slashMenu.matches.length > 0 && (
          <div className="slash-popover" role="listbox" aria-label="表情斜杠补全">
            {slashMenu.matches.map((face, idx) => (
              <button
                key={face.id}
                type="button"
                role="option"
                aria-selected={idx === slashMenu.selectedIdx}
                className={`slash-item ${idx === slashMenu.selectedIdx ? 'selected' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertNodeAtCaret(face, slashMenu.tokenLen, '');
                }}
              >
                <img src={face.url} alt={face.name} className="slash-item-img" />
                <span className="slash-item-name">{face.name}</span>
                <span className="slash-item-code mono">/{face.code}</span>
              </button>
            ))}
          </div>
        )}

        <div
          ref={editorRef}
          contentEditable={!disabled}
          role="textbox"
          aria-multiline="true"
          aria-label="加密消息输入框"
          aria-disabled={disabled}
          data-placeholder={placeholder}
          className={`composer-rich-input ${disabled ? 'disabled' : ''}`}
          suppressContentEditableWarning
          onInput={() => {
            saveCurrentSelection();
            syncEmptyAndContent();
            evaluateSlashAtCaret();
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            saveCurrentSelection();
            syncEmptyAndContent();
            evaluateSlashAtCaret();
          }}
          onKeyUp={saveCurrentSelection}
          onMouseUp={saveCurrentSelection}
          onBlur={saveCurrentSelection}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
        />
      </div>
    );
  },
);

RichComposer.displayName = 'RichComposer';
