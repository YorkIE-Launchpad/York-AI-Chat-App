import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import { consumeBrainstormComposerPrompt } from '../brainstorm/launch-brainstorm';
import { useIPC } from '../hooks/useIPC';
import type { ContentBlock, Skill } from '../types';
import { getInitialSessionTitle } from '../../shared/session-title';
import { isCustomWorkingDir, workingDirLabel } from '../utils/working-dir';
import { DivisionChooser } from './DivisionChooser';
import {
  ArrowUp,
  X,
  Paperclip,
  Mic,
  RefreshCw,
  Plus,
  Ghost,
  Package,
  PackageX,
  Hash,
  MessageSquare,
  FolderOpen,
  FileText,
  BookOpen,
} from 'lucide-react';

type AttachedFile = {
  name: string;
  path: string;
  size: number;
  type: string;
  inlineDataBase64?: string;
};

import { ModelSelector } from './ModelSelector';
import { ComposerModeDropdown } from './ComposerModeDropdown';
import { resolveGptImage25ModelId } from '../../shared/image-generation';
import { HubBudgetMeter } from './HubBudgetMeter';
import { ThinkingModeToggle } from './ThinkingModeToggle';
import { SlashCommandMenu } from './SlashCommandMenu';
import {
  useSlashCommands,
  isMeetingSlashSkill,
  isLoopStopBuiltinSkill,
} from '../hooks/useSlashCommands';
import { applySkillTriggerSelection } from '../../shared/skill-composer-trigger';
import { MeetingPicker, type AttachedMeeting } from './MeetingPicker';
import { ConnectorReferencePicker } from './ConnectorReferencePicker';
import { AttachmentImageThumb, FileAttachmentChip, ExternalReferenceChip } from './attachments';
import type { ExternalReferenceContent } from '../../shared/external-reference';
import { parseExternalReferenceUrl } from '../../shared/external-reference-urls';
import { ChatLoopPanel } from './ChatLoopPanel';
import { isImageExtension } from '../utils/attachment-preview';
import { handleComposerTextKeyDown } from '../utils/composer-text-editing';
import {
  isBrowserFileImage,
  loadComposerImageFromPath,
  mimeForAttachedFile,
  normalizeSelectedFiles,
} from '../utils/load-composer-image';
import { useDictation } from '../hooks/useDictation';
import { useMenuPlacement } from '../hooks/useMenuPlacement';
import { DictationButton } from './DictationButton';
import { ClientOutdatedUpdateActions } from './ClientOutdatedUpdateActions';
import {
  formatInterval,
  isLoopSlashInput,
  msToLoopInterval,
  parseLoopCommand,
} from '../../shared/loop/parse';
import { DEFAULT_GOAL_MAX_ITERATIONS } from '../../shared/loop/types';
import { divisionLabel } from '../../shared/workspace-division';
import { useAuth } from '../auth/AuthContext';
import { pickNextUpMeeting } from '../../shared/matter-time';
import { TodayBoard } from './today/TodayBoard';
import { useMatterToday } from './today/useMatterToday';
import { formatClock, greetingKey, relativeAgo } from './today/today-format';
import { ToolsHealthNote } from './health/ToolsHealthNote';
import { FOCUS_COMPOSER_EVENT } from '../hooks/useNavigation';
import { prefetchChatPanels } from '../utils/prefetch-chat-panels';
import { TooltipButton } from './ui/Tooltip';

export function WelcomeView() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const matter = useMatterToday();
  const [nowTick, setNowTick] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [prompt, setPrompt] = useState('');
  const [cursorIndex, setCursorIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isComposingRef = useRef(false);
  const [pastedImages, setPastedImages] = useState<
    Array<{ url: string; base64: string; mediaType: string }>
  >([]);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [attachedMeetings, setAttachedMeetings] = useState<AttachedMeeting[]>([]);
  const [attachedReferences, setAttachedReferences] = useState<ExternalReferenceContent[]>([]);
  const [referencePickerSource, setReferencePickerSource] = useState<
    ExternalReferenceContent['source'] | null
  >(null);
  const [meetingPickerOpen, setMeetingPickerOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [loopMenuOpen, setLoopMenuOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const actionsMenuRef = useRef<HTMLDivElement>(null);
  const actionsMenuPlacement = useMenuPlacement(actionsMenuRef, actionsMenuOpen, 480);
  const { startSession, sendImageTurn, changeWorkingDir, isElectron, invoke } = useIPC();
  const composerMode = useAppStore((state) => state.composerMode);
  const backendModelsCatalog = useAppStore((state) => state.backendModelsCatalog);

  useEffect(() => {
    prefetchChatPanels();
  }, []);

  useEffect(() => {
    const focus = () => textareaRef.current?.focus();
    window.addEventListener(FOCUS_COMPOSER_EVENT, focus);
    return () => window.removeEventListener(FOCUS_COMPOSER_EVENT, focus);
  }, []);
  const workingDir = useAppStore((state) => state.workingDir);
  const defaultWorkingDir = useAppStore((state) => state.defaultWorkingDir);
  const setWorkingDir = useAppStore((state) => state.setWorkingDir);
  const sessionWorkdir = workingDir || defaultWorkingDir || undefined;
  const customWorkingDir =
    workingDir && isCustomWorkingDir(workingDir, defaultWorkingDir) ? workingDir : null;
  const activeDivision = useAppStore((state) => state.activeDivision);
  const incognitoDraft = useAppStore((state) => state.incognitoDraft);
  const setIncognitoDraft = useAppStore((state) => state.setIncognitoDraft);
  const skillsOffDraft = useAppStore((state) => state.skillsOffDraft);
  const setSkillsOffDraft = useAppStore((state) => state.setSkillsOffDraft);
  const setGlobalNotice = useAppStore((state) => state.setGlobalNotice);
  const canSubmit =
    composerMode === 'image'
      ? prompt.trim().length > 0
      : prompt.trim().length > 0 ||
        pastedImages.length > 0 ||
        attachedFiles.length > 0 ||
        attachedMeetings.length > 0 ||
        attachedReferences.length > 0;
  const {
    isOpen: isSlashMenuOpen,
    filteredSkills: slashSkills,
    selectedIndex: slashSelectedIndex,
    selectedSkill: slashSelectedSkill,
    setSelectedIndex: setSlashSelectedIndex,
    moveSelection: moveSlashSelection,
    close: closeSlashMenu,
    openSkillPicker,
    meetingsReferenceAllowed,
    trigger: skillTrigger,
  } = useSlashCommands(prompt, cursorIndex, { catalogSkillsDisabled: skillsOffDraft });

  const handleSelectSlashSkill = useCallback(
    (skill: Skill) => {
      if (isMeetingSlashSkill(skill)) {
        setPrompt('');
        setCursorIndex(0);
        closeSlashMenu();
        setMeetingPickerOpen(true);
        return;
      }
      if (isLoopStopBuiltinSkill(skill)) {
        const next = skill.name === 'goal stop' ? '/goal stop' : '/loop stop';
        setPrompt(next);
        setCursorIndex(next.length);
        closeSlashMenu();
        return;
      }
      const insertText = skillTrigger?.mode === 'slash' ? `/${skill.name} ` : `@${skill.name} `;
      const { next, cursor } = applySkillTriggerSelection(
        prompt,
        skillTrigger,
        insertText,
        cursorIndex
      );
      setPrompt(next);
      setCursorIndex(cursor);
      closeSlashMenu();
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(cursor, cursor);
        }
      });
    },
    [closeSlashMenu, cursorIndex, prompt, skillTrigger]
  );
  useEffect(() => {
    if (!actionsMenuOpen && !loopMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!actionsMenuRef.current?.contains(event.target as Node)) {
        setActionsMenuOpen(false);
        setLoopMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setActionsMenuOpen(false);
        setLoopMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [actionsMenuOpen, loopMenuOpen]);

  const clearComposer = useCallback(() => {
    setPastedImages((prev) => {
      prev.forEach((img) => URL.revokeObjectURL(img.url));
      return [];
    });
    setPrompt('');
    if (textareaRef.current) {
      textareaRef.current.value = '';
    }
    setAttachedFiles([]);
    setAttachedMeetings([]);
    setAttachedReferences([]);
  }, []);

  const startSessionWithLoop = useCallback(
    async (input: {
      kind: 'interval' | 'goal';
      prompt: string;
      intervalMs: number;
      maxIterations?: number | null;
    }) => {
      if (!isElectron || !window.electronAPI.loop) {
        throw new Error(t('loop.startFailed'));
      }
      const contentBlocks: ContentBlock[] = [{ type: 'text', text: input.prompt }];
      const sessionTitle = getInitialSessionTitle(input.prompt);
      const session = await startSession(sessionTitle, contentBlocks, sessionWorkdir, {
        incognito: incognitoDraft || undefined,
      });
      if (!session?.id) {
        throw new Error(t('loop.startFailed'));
      }
      // First turn already ran via startSession — arm the timer only.
      await window.electronAPI.loop.start({
        sessionId: session.id,
        kind: input.kind,
        prompt: input.prompt,
        intervalMs: input.intervalMs,
        maxIterations:
          input.kind === 'goal' ? (input.maxIterations ?? DEFAULT_GOAL_MAX_ITERATIONS) : null,
        runImmediately: false,
      });
      setGlobalNotice({
        id: `loop-welcome-${Date.now()}`,
        type: 'success',
        message:
          input.kind === 'goal'
            ? t('loop.goalStarted', {
                interval: formatInterval(msToLoopInterval(input.intervalMs)),
                max: input.maxIterations ?? DEFAULT_GOAL_MAX_ITERATIONS,
              })
            : t('loop.started', {
                interval: formatInterval(msToLoopInterval(input.intervalMs)),
              }),
      });
      clearComposer();
      setLoopMenuOpen(false);
    },
    [clearComposer, incognitoDraft, isElectron, sessionWorkdir, setGlobalNotice, startSession, t]
  );

  const handleResetWorkingDir = () => {
    setWorkingDir(defaultWorkingDir);
  };

  const handleSelectFolder = async () => {
    try {
      const result = await changeWorkingDir(undefined, workingDir || undefined);
      if (!result.success && result.error && result.error !== 'User cancelled') {
        setGlobalNotice({
          id: `notice-workdir-select-${Date.now()}`,
          type: 'warning',
          message: `${t('welcome.selectWorkingFolderFailed')}: ${result.error}`,
        });
      }
    } catch (error) {
      setGlobalNotice({
        id: `notice-workdir-select-${Date.now()}`,
        type: 'error',
        message:
          error instanceof Error && error.message
            ? `${t('welcome.selectWorkingFolderFailed')}: ${error.message}`
            : t('welcome.selectWorkingFolderFailed'),
      });
    }
  };

  // Handle paste event for images
  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    const pastedText = e.clipboardData?.getData('text/plain')?.trim() ?? '';
    const parsedRef = pastedText ? parseExternalReferenceUrl(pastedText) : null;
    const imageItems = items
      ? Array.from(items).filter((item) => item.type.startsWith('image/'))
      : [];

    if (parsedRef && imageItems.length === 0) {
      e.preventDefault();
      try {
        const lookedUp = window.electronAPI?.references?.lookupUrl
          ? await window.electronAPI.references.lookupUrl(pastedText)
          : null;
        const next: ExternalReferenceContent = lookedUp
          ? {
              type: 'external_reference',
              source: lookedUp.source,
              externalId: lookedUp.externalId,
              title: lookedUp.title,
              url: lookedUp.url,
              subtitle: lookedUp.subtitle,
              meta: lookedUp.meta,
            }
          : {
              type: 'external_reference',
              source: parsedRef.source,
              externalId: parsedRef.externalId,
              title: parsedRef.title || parsedRef.externalId,
              url: parsedRef.url,
              subtitle: parsedRef.subtitle,
              meta: parsedRef.meta,
            };
        setAttachedReferences((prev) =>
          prev.some((item) => item.source === next.source && item.externalId === next.externalId)
            ? prev
            : [...prev, next]
        );
      } catch {
        setAttachedReferences((prev) =>
          prev.some(
            (item) => item.source === parsedRef.source && item.externalId === parsedRef.externalId
          )
            ? prev
            : [
                ...prev,
                {
                  type: 'external_reference',
                  source: parsedRef.source,
                  externalId: parsedRef.externalId,
                  title: parsedRef.title || parsedRef.externalId,
                  url: parsedRef.url,
                  subtitle: parsedRef.subtitle,
                  meta: parsedRef.meta,
                },
              ]
        );
      }
      return;
    }

    if (!items) return;
    if (imageItems.length === 0) return;

    e.preventDefault();

    const newImages: Array<{ url: string; base64: string; mediaType: string }> = [];

    for (const item of imageItems) {
      const blob = item.getAsFile();
      if (!blob) continue;

      try {
        // Resize if needed to stay under API limit
        const resizedBlob = await resizeImageIfNeeded(blob);
        const base64 = await blobToBase64(resizedBlob);
        const url = URL.createObjectURL(resizedBlob);
        newImages.push({
          url,
          base64,
          mediaType: resizedBlob.type,
        });
      } catch (err) {
        console.error('Failed to process pasted image:', err);
      }
    }

    setPastedImages((prev) => [...prev, ...newImages]);
  };

  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        // Remove data URL prefix (e.g., "data:image/png;base64,")
        const base64 = result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  // Resize and compress image if needed to stay under 5MB base64 limit
  const resizeImageIfNeeded = async (blob: Blob): Promise<Blob> => {
    // Claude API limit is 5MB for base64 encoded images
    // Base64 encoding increases size by ~33%, so we target 3.75MB for the blob
    const MAX_BLOB_SIZE = 3.75 * 1024 * 1024; // 3.75MB

    if (blob.size <= MAX_BLOB_SIZE) {
      return blob; // No need to resize
    }

    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(blob);

      img.onload = () => {
        URL.revokeObjectURL(url);

        // Calculate scaling factor to reduce file size
        // We use a more aggressive approach: scale down until size is acceptable
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Failed to get canvas context'));
          return;
        }

        // Start with a scale factor based on size ratio
        const scale = Math.sqrt(MAX_BLOB_SIZE / blob.size);
        const quality = 0.9;

        const attemptCompress = (currentScale: number, currentQuality: number): Promise<Blob> => {
          canvas.width = Math.floor(img.width * currentScale);
          canvas.height = Math.floor(img.height * currentScale);

          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          return new Promise((resolveBlob) => {
            canvas.toBlob(
              (compressedBlob) => {
                if (!compressedBlob) {
                  reject(new Error('Failed to compress image'));
                  return;
                }

                // If still too large, try again with lower quality or scale
                if (
                  compressedBlob.size > MAX_BLOB_SIZE &&
                  (currentQuality > 0.5 || currentScale > 0.3)
                ) {
                  const newQuality = Math.max(0.5, currentQuality - 0.1);
                  const newScale = currentQuality <= 0.5 ? currentScale * 0.9 : currentScale;
                  attemptCompress(newScale, newQuality).then(resolveBlob);
                } else {
                  resolveBlob(compressedBlob);
                }
              },
              blob.type || 'image/jpeg',
              currentQuality
            );
          });
        };

        attemptCompress(scale, quality).then(resolve).catch(reject);
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Failed to load image'));
      };

      img.src = url;
    });
  };

  const removeImage = (index: number) => {
    setPastedImages((prev) => {
      const updated = [...prev];
      URL.revokeObjectURL(updated[index].url);
      updated.splice(index, 1);
      return updated;
    });
  };

  const removeFile = (index: number) => {
    setAttachedFiles((prev) => {
      const updated = [...prev];
      updated.splice(index, 1);
      return updated;
    });
  };

  const handleFileSelect = async () => {
    if (!isElectron || !window.electronAPI) {
      console.log('[WelcomeView] Not in Electron, file selection not available');
      return;
    }

    try {
      const selected = normalizeSelectedFiles(await window.electronAPI.selectFiles());
      if (selected.length === 0) return;

      const newFiles: AttachedFile[] = [];
      const newImages: Array<{ url: string; base64: string; mediaType: string }> = [];

      for (const file of selected) {
        if (isImageExtension(file.name)) {
          const image = await loadComposerImageFromPath(
            file.path,
            file.name,
            resizeImageIfNeeded,
            blobToBase64,
            file.dataUrl
          );
          if (image) {
            newImages.push(image);
            continue;
          }
        }

        newFiles.push({
          name: file.name,
          path: file.path,
          size: file.size,
          type: mimeForAttachedFile(file.name, file.mimeType),
        });
      }

      if (newImages.length > 0) {
        setPastedImages((prev) => [...prev, ...newImages]);
      }
      if (newFiles.length > 0) {
        setAttachedFiles((prev) => [...prev, ...newFiles]);
      }
    } catch (error) {
      console.error('[WelcomeView] Error selecting files:', error);
    }
  };

  // Handle drag and drop for images
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = Array.from(e.dataTransfer.files);
    const imageFiles = files.filter((file) => isBrowserFileImage(file));
    const otherFiles = files.filter((file) => !isBrowserFileImage(file));

    if (imageFiles.length > 0) {
      const newImages: Array<{ url: string; base64: string; mediaType: string }> = [];

      for (const file of imageFiles) {
        try {
          // Resize if needed to stay under API limit
          const resizedBlob = await resizeImageIfNeeded(file);
          const base64 = await blobToBase64(resizedBlob);
          const url = URL.createObjectURL(resizedBlob);
          newImages.push({
            url,
            base64,
            mediaType: resizedBlob.type || mimeForAttachedFile(file.name, file.type),
          });
        } catch (err) {
          console.error('Failed to process dropped image:', err);
        }
      }

      setPastedImages((prev) => [...prev, ...newImages]);
    }

    if (otherFiles.length > 0) {
      const newFiles = await Promise.all(
        otherFiles.map(async (file) => {
          const droppedPath = 'path' in file && typeof file.path === 'string' ? file.path : '';
          const inlineDataBase64 = droppedPath ? undefined : await blobToBase64(file);

          return {
            name: file.name,
            path: droppedPath,
            size: file.size,
            type: mimeForAttachedFile(file.name, file.type),
            inlineDataBase64,
          };
        })
      );

      setAttachedFiles((prev) => [...prev, ...newFiles]);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();

    // Get value from ref to handle both controlled and uncontrolled cases
    const currentPrompt = textareaRef.current?.value || prompt;

    if (
      (!currentPrompt.trim() &&
        pastedImages.length === 0 &&
        attachedFiles.length === 0 &&
        attachedMeetings.length === 0 &&
        attachedReferences.length === 0) ||
      isSubmitting
    )
      return;

    if (activeDivision?.kind === 'folder' && !activeDivision.folderId) {
      setGlobalNotice({
        id: `folder-required-${Date.now()}`,
        type: 'info',
        message: 'Create a folder in the sidebar before starting a chat.',
      });
      return;
    }

    if (composerMode !== 'image') {
      try {
        const consumed = await consumeBrainstormComposerPrompt(currentPrompt, invoke);
        if (consumed) {
          setPrompt('');
          setCursorIndex(0);
          return;
        }
      } catch (error) {
        setGlobalNotice({
          id: `brainstorm-start-${Date.now()}`,
          type: 'error',
          message: error instanceof Error ? error.message : 'Could not start the brainstorm',
        });
        return;
      }
    }

    prefetchChatPanels();

    if (composerMode === 'image' && isElectron) {
      if (!currentPrompt.trim()) return;
      const modelId = resolveGptImage25ModelId(backendModelsCatalog);
      if (!modelId) {
        setGlobalNotice({
          id: `image-access-${Date.now()}`,
          type: 'error',
          message: t('composer.imageAccessRequired'),
          messageKey: 'composer.imageAccessRequired',
        });
        return;
      }
      const contentBlocks: ContentBlock[] = [];
      pastedImages.forEach((img) => {
        contentBlocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: img.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: img.base64,
          },
        });
      });
      for (const file of attachedFiles) {
        if (!isImageExtension(file.name)) continue;
        if (file.inlineDataBase64) {
          const mediaType = (file.type.startsWith('image/') ? file.type : null) || 'image/jpeg';
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: file.inlineDataBase64,
            },
          });
          continue;
        }
        const image = await loadComposerImageFromPath(
          file.path,
          file.name,
          resizeImageIfNeeded,
          blobToBase64
        );
        if (image) {
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: image.mediaType as
                | 'image/jpeg'
                | 'image/png'
                | 'image/gif'
                | 'image/webp',
              data: image.base64,
            },
          });
        }
      }
      contentBlocks.push({ type: 'text', text: currentPrompt.trim() });
      const sessionTitle = getInitialSessionTitle(currentPrompt);
      const promptText = currentPrompt.trim();
      setIsSubmitting(true);
      try {
        clearComposer();
        await sendImageTurn(modelId, promptText, contentBlocks, {
          title: sessionTitle,
          cwd: sessionWorkdir,
          incognito: incognitoDraft || undefined,
        });
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Intercept /loop and /goal on the main welcome composer
    if (isElectron && isLoopSlashInput(currentPrompt.trim())) {
      setIsSubmitting(true);
      try {
        const parsed = parseLoopCommand(currentPrompt.trim());
        if (parsed.type === 'usage') {
          setGlobalNotice({
            id: `loop-usage-${Date.now()}`,
            type: 'info',
            message: t('loop.usage'),
          });
          return;
        }
        if (parsed.type === 'stop') {
          setGlobalNotice({
            id: `loop-stop-welcome-${Date.now()}`,
            type: 'info',
            message: t('loop.stopNeedsSession'),
          });
          return;
        }
        if (parsed.type === 'loop' || parsed.type === 'goal') {
          await startSessionWithLoop({
            kind: parsed.type === 'goal' ? 'goal' : 'interval',
            prompt: parsed.type === 'goal' ? parsed.goal : parsed.prompt,
            intervalMs: parsed.interval.ms,
            maxIterations: parsed.type === 'goal' ? parsed.maxIterations : null,
          });
          return;
        }
      } catch (err) {
        setGlobalNotice({
          id: `loop-start-${Date.now()}`,
          type: 'error',
          message: err instanceof Error ? err.message : t('loop.startFailed'),
        });
        return;
      } finally {
        setIsSubmitting(false);
      }
    }

    // Build content blocks
    const contentBlocks: ContentBlock[] = [];

    // Add images first
    pastedImages.forEach((img) => {
      contentBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
          data: img.base64,
        },
      });
    });

    for (const file of attachedFiles) {
      if (isImageExtension(file.name)) {
        if (file.inlineDataBase64) {
          const mediaType = (file.type.startsWith('image/') ? file.type : null) || 'image/jpeg';
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: file.inlineDataBase64,
            },
          });
          continue;
        }

        const image = await loadComposerImageFromPath(
          file.path,
          file.name,
          resizeImageIfNeeded,
          blobToBase64
        );
        if (image) {
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: image.mediaType as
                | 'image/jpeg'
                | 'image/png'
                | 'image/gif'
                | 'image/webp',
              data: image.base64,
            },
          });
          continue;
        }
      }

      contentBlocks.push({
        type: 'file_attachment',
        filename: file.name,
        relativePath: file.path,
        size: file.size,
        mimeType: file.type,
        inlineDataBase64: file.inlineDataBase64,
      });
    }

    attachedMeetings.forEach((meeting) => {
      contentBlocks.push({
        type: 'meeting_attachment',
        meetingId: meeting.meetingId,
        title: meeting.title,
        includeTranscript: meeting.includeTranscript,
      });
    });

    attachedReferences.forEach((reference) => {
      contentBlocks.push(reference);
    });

    // Add text if present
    if (currentPrompt.trim()) {
      contentBlocks.push({
        type: 'text',
        text: currentPrompt.trim(),
      });
    }

    // Prefer selected folder, else app default working directory.
    const sessionTitle = getInitialSessionTitle(
      currentPrompt,
      attachedFiles[0]?.name || attachedMeetings[0]?.title || attachedReferences[0]?.title
    );
    setIsSubmitting(true);
    try {
      // Opens chat immediately (optimistic pending session); reconciles after IPC.
      const session = await startSession(sessionTitle, contentBlocks, sessionWorkdir, {
        incognito: incognitoDraft || undefined,
      });
      if (session) {
        clearComposer();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Auto-adjust textarea height based on content
  const adjustTextareaHeight = () => {
    const textarea = textareaRef.current;
    if (textarea) {
      // Reset height to auto to get the correct scrollHeight
      textarea.style.height = 'auto';
      // Set max height to 200px (about 8 lines), then scroll
      const maxHeight = 200;
      const newHeight = Math.min(textarea.scrollHeight, maxHeight);
      textarea.style.height = `${newHeight}px`;
      // Show scrollbar if content exceeds max height
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
    }
  };

  // Adjust height when prompt changes
  useEffect(() => {
    adjustTextareaHeight();
  }, [prompt]);

  const {
    status: dictationStatus,
    errorKind: dictationErrorKind,
    isAvailable: dictationAvailable,
    toggle: toggleDictation,
  } = useDictation({
    enabled: isElectron,
    getPrompt: () => prompt,
    onTranscript: (next) => {
      setPrompt(next);
    },
  });

  const composer = (
    <form
      onSubmit={handleSubmit}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`composer-shell relative rounded-[14px] border border-border bg-surface px-3.5 pb-2.5 pt-3.5 space-y-3 transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-[3px] focus-within:ring-accent/15 ${
        isDragging ? 'ring-2 ring-accent bg-accent/5' : ''
      }`}
    >
      <SlashCommandMenu
        open={isSlashMenuOpen}
        skills={slashSkills}
        selectedIndex={slashSelectedIndex}
        onSelect={handleSelectSlashSkill}
        onHoverIndex={setSlashSelectedIndex}
        onClose={closeSlashMenu}
      />
      {/* Image previews */}
      {pastedImages.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 pb-2 border-b border-border w-full">
          {pastedImages.map((img, index) => (
            <AttachmentImageThumb
              key={img.url || `pasted-image-${index}`}
              src={img.url}
              alt={t('welcome.pastedImageAlt', { index: index + 1 })}
              variant="grid"
              removeButton={
                <TooltipButton
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeImage(index);
                  }}
                  tooltip={t('common.removeImage')}
                  aria-label={t('common.removeImage')}
                  className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-error text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <X className="w-3 h-3" />
                </TooltipButton>
              }
            />
          ))}
        </div>
      )}

      {/* File attachments */}
      {attachedFiles.length > 0 && (
        <div className="space-y-2 mb-3">
          {attachedFiles.map((file, index) => (
            <FileAttachmentChip
              key={file.path || `attached-file-${index}`}
              filename={file.name}
              className="group"
              removeButton={
                <TooltipButton
                  type="button"
                  onClick={() => removeFile(index)}
                  tooltip={t('common.removeFile')}
                  aria-label={t('common.removeFile')}
                  className="w-6 h-6 rounded-full bg-error/10 hover:bg-error/20 text-error flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </TooltipButton>
              }
            />
          ))}
        </div>
      )}

      {attachedMeetings.length > 0 && (
        <div className="space-y-2 mb-3">
          {attachedMeetings.map((meeting) => (
            <div
              key={meeting.meetingId}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-muted border border-border group"
            >
              <Mic className="h-4 w-4 flex-shrink-0 text-accent" />
              <div className="flex-1 min-w-0">
                <p className="text-sm text-text-primary truncate">{meeting.title}</p>
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-text-muted">
                  <input
                    type="checkbox"
                    checked={Boolean(meeting.includeTranscript)}
                    onChange={(e) =>
                      setAttachedMeetings((prev) =>
                        prev.map((item) =>
                          item.meetingId === meeting.meetingId
                            ? { ...item, includeTranscript: e.target.checked }
                            : item
                        )
                      )
                    }
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  {t('meetings.includeTranscript')}
                </label>
              </div>
              <TooltipButton
                type="button"
                onClick={() =>
                  setAttachedMeetings((prev) =>
                    prev.filter((item) => item.meetingId !== meeting.meetingId)
                  )
                }
                tooltip={t('common.removeMeeting')}
                aria-label={t('common.removeMeeting')}
                className="w-6 h-6 rounded-full bg-error/10 hover:bg-error/20 text-error flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
              >
                <X className="w-3.5 h-3.5" />
              </TooltipButton>
            </div>
          ))}
        </div>
      )}

      {attachedReferences.length > 0 && (
        <div className="space-y-2 mb-3">
          {attachedReferences.map((reference) => (
            <ExternalReferenceChip
              key={`${reference.source}:${reference.externalId}`}
              reference={reference}
              className="group"
              removeButton={
                <TooltipButton
                  type="button"
                  onClick={() =>
                    setAttachedReferences((prev) =>
                      prev.filter(
                        (item) =>
                          !(
                            item.source === reference.source &&
                            item.externalId === reference.externalId
                          )
                      )
                    )
                  }
                  tooltip={t('references.remove')}
                  aria-label={t('references.remove')}
                  className="w-6 h-6 rounded-full bg-error/10 hover:bg-error/20 text-error flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </TooltipButton>
              }
            />
          ))}
        </div>
      )}

      {/* Text Input - Auto-resizing */}
      <textarea
        ref={textareaRef}
        value={prompt}
        spellCheck={true}
        onChange={(e) => {
          setPrompt(e.target.value);
          setCursorIndex(e.target.selectionStart ?? e.target.value.length);
          adjustTextareaHeight();
        }}
        onSelect={(e) => {
          const target = e.target as HTMLTextAreaElement;
          setCursorIndex(target.selectionStart ?? target.value.length);
        }}
        onKeyUp={(e) => {
          const target = e.target as HTMLTextAreaElement;
          setCursorIndex(target.selectionStart ?? target.value.length);
        }}
        onClick={(e) => {
          const target = e.target as HTMLTextAreaElement;
          setCursorIndex(target.selectionStart ?? target.value.length);
        }}
        onCompositionStart={() => {
          isComposingRef.current = true;
        }}
        onCompositionEnd={() => {
          isComposingRef.current = false;
        }}
        onPaste={handlePaste}
        placeholder={
          composerMode === 'image'
            ? t('composer.imagePromptPlaceholder')
            : t('welcome.placeholderSkillHint')
        }
        rows={1}
        style={{ minHeight: '48px', maxHeight: '200px' }}
        className="w-full resize-none bg-transparent border-none outline-none text-text-primary placeholder:text-text-muted text-[15px] leading-normal overflow-hidden"
        onKeyDown={(e) => {
          if (isSlashMenuOpen) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              moveSlashSelection(1);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              moveSlashSelection(-1);
              return;
            }
            if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && slashSelectedSkill) {
              if (e.nativeEvent.isComposing || isComposingRef.current || e.keyCode === 229) {
                return;
              }
              e.preventDefault();
              handleSelectSlashSkill(slashSelectedSkill);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              closeSlashMenu();
              return;
            }
          }
          if (
            !e.nativeEvent.isComposing &&
            !isComposingRef.current &&
            handleComposerTextKeyDown(e, e.currentTarget)
          ) {
            return;
          }
          // Enter to send, Shift+Enter for new line
          if (e.key === 'Enter' && !e.shiftKey) {
            if (e.nativeEvent.isComposing || isComposingRef.current || e.keyCode === 229) {
              return;
            }
            e.preventDefault();
            handleSubmit();
          }
        }}
      />

      {/* Bottom Actions */}
      <div className="composer-toolbar">
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative" ref={actionsMenuRef}>
            <TooltipButton
              type="button"
              onClick={() => {
                setLoopMenuOpen(false);
                setActionsMenuOpen((open) => !open);
              }}
              className={`flex h-9 w-9 items-center justify-center rounded-2xl transition-colors ${
                actionsMenuOpen || loopMenuOpen
                  ? 'bg-accent/10 text-accent'
                  : 'text-text-muted hover:bg-surface-hover hover:text-text-primary'
              }`}
              tooltip={t('welcome.actionsMenu')}
              aria-label={t('welcome.actionsMenu')}
              aria-expanded={actionsMenuOpen || loopMenuOpen}
              aria-haspopup="menu"
            >
              <Plus className="h-5 w-5" />
            </TooltipButton>
            {actionsMenuOpen && (
              <div
                role="menu"
                style={{ maxHeight: actionsMenuPlacement.maxHeight }}
                className={`absolute left-0 z-30 min-w-[14rem] overflow-y-auto rounded-[1.25rem] border border-border-subtle bg-background shadow-elevated ${
                  actionsMenuPlacement.direction === 'up'
                    ? 'bottom-[calc(100%+8px)]'
                    : 'top-[calc(100%+8px)]'
                }`}
              >
                <div className="space-y-0.5 p-1.5">
                  {composerMode !== 'image' && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        void handleSelectFolder();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <FolderOpen className="h-4 w-4 text-text-muted" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                        {customWorkingDir
                          ? workingDirLabel(customWorkingDir)
                          : t('welcome.selectWorkingFolder')}
                      </span>
                    </button>
                  )}
                  {composerMode !== 'image' && customWorkingDir && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        handleResetWorkingDir();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <X className="h-4 w-4 text-text-muted" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                        {t('welcome.resetWorkingFolder')}
                      </span>
                    </button>
                  )}
                  {isElectron && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        void handleFileSelect();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <Paperclip className="h-4 w-4 text-text-muted" />
                      <span className="text-[13px] font-medium">{t('welcome.attachFiles')}</span>
                    </button>
                  )}
                  {composerMode !== 'image' && isElectron && !skillsOffDraft && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        openSkillPicker();
                        requestAnimationFrame(() => textareaRef.current?.focus());
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <Package className="h-4 w-4 text-accent" />
                      <span className="text-[13px] font-medium">{t('skills.mentionFromMenu')}</span>
                    </button>
                  )}
                  {composerMode !== 'image' && isElectron && meetingsReferenceAllowed && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        setMeetingPickerOpen(true);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <Mic className="h-4 w-4 text-accent" />
                      <span className="text-[13px] font-medium">{t('meetings.attachMeeting')}</span>
                    </button>
                  )}
                  {composerMode !== 'image' && isElectron && (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setReferencePickerSource('drive');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                      >
                        <FileText className="h-4 w-4 text-accent" />
                        <span className="text-[13px] font-medium">{t('references.drive')}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setReferencePickerSource('slack');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                      >
                        <MessageSquare className="h-4 w-4 text-accent" />
                        <span className="text-[13px] font-medium">{t('references.slack')}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setReferencePickerSource('jira');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                      >
                        <Hash className="h-4 w-4 text-accent" />
                        <span className="text-[13px] font-medium">{t('references.jira')}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionsMenuOpen(false);
                          setReferencePickerSource('confluence');
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                      >
                        <BookOpen className="h-4 w-4 text-accent" />
                        <span className="text-[13px] font-medium">
                          {t('references.confluence')}
                        </span>
                      </button>
                    </>
                  )}
                  {composerMode !== 'image' && isElectron && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        setLoopMenuOpen(true);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      <RefreshCw className="h-4 w-4 text-text-muted" />
                      <span className="text-[13px] font-medium">{t('loop.menuButton')}</span>
                    </button>
                  )}
                  {composerMode !== 'image' && isElectron && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsMenuOpen(false);
                        setSkillsOffDraft(!skillsOffDraft);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-text-primary transition-colors hover:bg-surface-hover"
                    >
                      {skillsOffDraft ? (
                        <Package className="h-4 w-4 text-accent" />
                      ) : (
                        <PackageX className="h-4 w-4 text-text-muted" />
                      )}
                      <span className="text-[13px] font-medium">
                        {skillsOffDraft ? t('skills.enableForChat') : t('skills.disableForChat')}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}
            <ChatLoopPanel
              open={loopMenuOpen}
              align="left"
              initialText={prompt.trim()}
              activeStatus={null}
              onClose={() => setLoopMenuOpen(false)}
              onStart={async ({ kind, prompt: loopPrompt, intervalMs, maxIterations }) => {
                setIsSubmitting(true);
                try {
                  await startSessionWithLoop({
                    kind,
                    prompt: loopPrompt,
                    intervalMs,
                    maxIterations,
                  });
                } finally {
                  setIsSubmitting(false);
                }
              }}
              onStop={async () => {
                setLoopMenuOpen(false);
              }}
            />
          </div>
          <ComposerModeDropdown disabled={isSubmitting} />
          {composerMode !== 'image' && skillsOffDraft && (
            <TooltipButton
              type="button"
              onClick={() => setSkillsOffDraft(false)}
              className="flex h-8 shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
              tooltip={t('skills.enableForChat')}
            >
              <PackageX className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t('skills.disabledForChatBadge')}</span>
            </TooltipButton>
          )}
          {customWorkingDir && composerMode !== 'image' && (
            <span className="composer-working-dir flex h-8 min-w-0 max-w-[12rem] items-center rounded-lg pl-2 text-xs text-text-muted">
              <span className="truncate" title={customWorkingDir}>
                {workingDirLabel(customWorkingDir)}
              </span>
              <TooltipButton
                type="button"
                onClick={handleResetWorkingDir}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-text-primary"
                tooltip={t('welcome.resetWorkingFolder')}
                aria-label={t('welcome.resetWorkingFolder')}
              >
                <X className="h-3.5 w-3.5" />
              </TooltipButton>
            </span>
          )}
        </div>

        <div className="composer-toolbar-end gap-2">
          {composerMode !== 'image' && <ThinkingModeToggle />}
          {composerMode !== 'image' && <ModelSelector />}
          <HubBudgetMeter />
          {dictationAvailable && (
            <DictationButton
              status={dictationStatus}
              errorKind={dictationErrorKind}
              disabled={isSubmitting}
              onToggle={toggleDictation}
            />
          )}
          <TooltipButton
            type="submit"
            disabled={!canSubmit || isSubmitting}
            onPointerEnter={() => prefetchChatPanels()}
            aria-label={t('welcome.letsGo')}
            tooltip={t('welcome.letsGo')}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" />
          </TooltipButton>
        </div>
      </div>
    </form>
  );

  const snapshot = matter.snapshot;
  const firstName = user?.name?.trim().split(/\s+/)[0] || '';
  const greeting = firstName
    ? t(greetingKey(nowTick.getHours()), { name: firstName })
    : t(`${greetingKey(nowTick.getHours())}NoName`);
  const needCount = snapshot.items.filter((i) => i.orbit === 'now').length;
  const briefLead = !matter.enabled
    ? null
    : needCount > 0
      ? t('today.brief.needYou', { count: needCount })
      : snapshot.items.length > 0
        ? t('today.brief.nothingUrgent')
        : null;
  const briefBody = matter.enabled
    ? snapshot.morningBrief?.trim() || snapshot.pulse?.trim() || ''
    : t('today.brief.disabled');
  const dateLine = nowTick.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const nextMeeting = pickNextUpMeeting(snapshot.meetings, nowTick.getTime());
  const suggestions = [
    nextMeeting?.title
      ? t('today.suggest.prepMeeting', {
          time: formatClock(nextMeeting.startMs),
          title: nextMeeting.title,
        })
      : null,
    t('today.suggest.timesheet'),
    t('today.suggest.slack'),
    t('today.suggest.whoIsOut'),
  ].filter((s): s is string => Boolean(s));

  const runSuggestion = async (text: string) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await startSession(getInitialSessionTitle(text), [{ type: 'text', text }], sessionWorkdir, {
        incognito: incognitoDraft || undefined,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const hero = (
    <div>
      <p className="mb-1.5 text-[12px] text-text-muted">
        {dateLine}
        {matter.enabled ? (
          <>
            {' · '}
            {snapshot.scanning
              ? t('today.checking')
              : t('today.lastChecked', {
                  when: relativeAgo(t, snapshot.lastScan?.finishedAt ?? null),
                })}
          </>
        ) : null}
        {activeDivision ? (
          <>
            {' · '}
            {t('today.newChatsIn', { workspace: divisionLabel(activeDivision) })}
          </>
        ) : null}
      </p>
      <h1 className="m-0 text-[30px] font-semibold tracking-[-0.02em] text-text-primary">
        {greeting}
      </h1>
      {briefLead || briefBody ? (
        <p className="mb-[22px] mt-2 max-w-[760px] text-[15px] leading-[1.6] text-text-secondary">
          {briefLead ? <b className="font-semibold text-text-primary">{briefLead}</b> : null}
          {briefLead && briefBody ? ' ' : null}
          {briefBody}
        </p>
      ) : (
        <div className="h-[22px]" />
      )}
      <div className="mb-[18px] -mt-2 empty:hidden">
        <ToolsHealthNote />
      </div>
      {incognitoDraft && (
        <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-dashed border-border bg-surface px-3 py-1.5 text-xs text-text-secondary">
          <Ghost className="w-3.5 h-3.5 text-text-muted" />
          <span className="font-medium text-text-primary">{t('welcome.incognitoActive')}</span>
          <span className="text-text-muted">·</span>
          <span>{t('welcome.incognitoActiveHint')}</span>
          <TooltipButton
            type="button"
            onClick={() => setIncognitoDraft(false)}
            className="ml-1 rounded-full p-0.5 text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
            tooltip={t('common.close')}
          >
            <X className="w-3 h-3" />
          </TooltipButton>
        </div>
      )}
      {composer}
      {dictationStatus === 'error' && dictationErrorKind === 'client_outdated' ? (
        <ClientOutdatedUpdateActions className="mt-3" />
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => void runSuggestion(s)}
            disabled={isSubmitting}
            className="h-[30px] max-w-full truncate rounded-full border border-border-subtle bg-transparent px-3 text-[12.5px] text-text-secondary transition-colors hover:border-border hover:bg-surface hover:text-text-primary disabled:opacity-50"
          >
            {s}
          </button>
        ))}
        <button
          type="button"
          onClick={() => {
            useAppStore.getState().setActiveBrainstormId(null);
            useAppStore.getState().setShowBrainstorm(true);
          }}
          className="h-[30px] max-w-full truncate rounded-full border border-border-subtle bg-transparent px-3 text-[12.5px] text-text-secondary transition-colors hover:border-border hover:bg-surface hover:text-text-primary"
        >
          {t('nav.brainstorm', 'Brainstorm')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-[1180px] animate-fade-in px-6 py-8 md:px-9 md:py-9">
        {!activeDivision ? (
          <>
            <h1 className="m-0 text-[30px] font-semibold tracking-[-0.02em] text-text-primary">
              {greeting}
            </h1>
            <p className="mb-6 mt-2 text-[15px] text-text-secondary">{t('today.pickWorkspace')}</p>
            <DivisionChooser />
          </>
        ) : (
          <TodayBoard matter={matter} hero={hero} />
        )}
      </div>
      <MeetingPicker
        open={meetingPickerOpen}
        onClose={() => setMeetingPickerOpen(false)}
        excludeIds={attachedMeetings.map((item) => item.meetingId)}
        onSelect={(meeting) => {
          setAttachedMeetings((prev) =>
            prev.some((item) => item.meetingId === meeting.meetingId) ? prev : [...prev, meeting]
          );
        }}
      />
      <ConnectorReferencePicker
        open={referencePickerSource !== null}
        source={referencePickerSource}
        onClose={() => setReferencePickerSource(null)}
        excludeIds={attachedReferences.map((item) => item.externalId)}
        onSelect={(item) => {
          setAttachedReferences((prev) =>
            prev.some((ref) => ref.source === item.source && ref.externalId === item.externalId)
              ? prev
              : [
                  ...prev,
                  {
                    type: 'external_reference',
                    source: item.source,
                    externalId: item.externalId,
                    title: item.title,
                    url: item.url,
                    subtitle: item.subtitle,
                    meta: item.meta,
                  },
                ]
          );
        }}
      />
    </div>
  );
}
