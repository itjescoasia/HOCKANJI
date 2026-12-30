import { playTTS, generateAndUploadTTS , playAudioUrl} from '../utils/playTTS';
import { notify } from '../utils/feedback';
import localforage from 'localforage';
import { auth, storage, db } from '../lib/firebase';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { doc, setDoc, getDoc, deleteDoc } from 'firebase/firestore';
import Markdown from 'react-markdown';
import React, { useState, useEffect } from "react";
import { Conversation, DialogueSentence, KanjiCard } from "../types";
import { PlusCircle, Search, Trash2, ArrowLeft, Plus, Edit2, Check, X, Info, Lightbulb, Lock, Unlock, GripVertical, List, Presentation, ChevronLeft, ChevronRight, Copy, Brain, Volume2, Download, Eye, ArrowRight, ArrowRightLeft, Music, RotateCcw } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import {
  DragDropContext,
  Droppable,
  Draggable,
  DropResult,
} from "@hello-pangea/dnd";
import Fuse from "fuse.js";
import { formatCreatedAt, getVietnamDate } from "../lib/dateUtils";
import { renderExampleHighlight, tokenizeExampleText, RelatedHighlight, HighlightProvider, HighlightVietnamese } from "../utils/highlight";
import { normalizeSentence } from "../utils/stringUtils";
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from "docx";
import { saveAs } from "file-saver";

interface ConversationViewProps {
  conversations: Conversation[];
  onAddConversation: (conversation: Conversation) => void;
  onRemoveConversation: (id: string) => void;
  onUpdateConversation: (id: string, updates: Partial<Conversation>) => void;
  onUpdateCard?: (id: string, updates: Partial<KanjiCard>) => void;
  onReviewCard?: (id: string, grade: 'forgot' | 'hard' | 'good' | 'easy') => void;
  onRecordReview?: (isCorrect: boolean) => void;
  mainDeck: KanjiCard[];
  onStartTopicReview?: (topicDeck: any[]) => void;
  onAddIntensiveWord?: (word: any) => void;
}


const fileToBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = error => reject(error);
  });
};

const playAudio = (e?: React.MouseEvent, text?: string | null, audioUrl?: string | null) => {
  if (e) e.stopPropagation();
  if (audioUrl) {
    playAudioUrl(audioUrl, text);
  } else if (text) {
    playTTS(text);
  }
};

export default function ConversationView({
  conversations,
  onAddConversation,
  onRemoveConversation,
  onUpdateConversation,
  onUpdateCard,
  onReviewCard,
  onRecordReview,
  mainDeck,
  onStartTopicReview,
  onAddIntensiveWord,
}: ConversationViewProps) {
  const [viewState, setViewState] = useState<"list" | "add" | "detail">("list");
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isDeleteUnlocked, setIsDeleteUnlocked] = useState(false);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");

  const selectedConv = conversations.find((c) => c.id === selectedConvId);

  const searchResults = React.useMemo(() => {
    if (!searchQuery.trim()) return null;
    
    const cleanText = (str) => {
      if (!str) return "";
      return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/đ/g, "d").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    };
    
    const query = cleanText(searchQuery);
    const queryWords = query.split(/\s+/).filter(Boolean);
    if (queryWords.length === 0) return null;
    
    const results = [];
    
    conversations.forEach(conv => {
      const titleMatch = cleanText(conv.title).includes(query);
      const descMatch = cleanText(conv.description).includes(query);
      
      let matchedAnyDialogue = false;
      
      conv.dialogues.forEach(d => {
        const j = cleanText(d.japanese);
        const v = cleanText(d.vietnamese);
        const h = cleanText(d.hiragana);
        const r = cleanText(d.romaji);
        
        const textToSearch = `${j} ${v} ${h} ${r}`;
        const wordsToSearch = textToSearch.split(/\s+/).filter(Boolean);
        
        let isMatch = false;
        let score = 0;
        
        if (textToSearch.includes(query)) {
          isMatch = true;
          score = 100;
        } else {
          // Count how many words in the query match ANY word in the target exactly (or as a prefix)
          let matchCount = 0;
          for (const qw of queryWords) {
            if (wordsToSearch.some(tw => tw === qw || tw.startsWith(qw))) {
              matchCount++;
            }
          }
          
          if (matchCount > 0 && (matchCount / queryWords.length) >= 0.5) {
            isMatch = true;
            score = Math.round((matchCount / queryWords.length) * 100);
          }
        }
        
        if (isMatch) {
          matchedAnyDialogue = true;
          results.push({
            type: 'dialogue',
            dialogue: d,
            conversation: conv,
            score
          });
        }
      });
      
      if ((titleMatch || descMatch) && !matchedAnyDialogue) {
        results.push({
          type: 'conversation',
          conversation: conv,
          score: titleMatch ? 100 : 80
        });
      }
    });
    
    // Sort by score descending, then by type (dialogue first)
    return results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.type !== b.type) return a.type === 'dialogue' ? -1 : 1;
      return 0;
    });
  }, [conversations, searchQuery]);


  const handleConvDragEnd = (result: DropResult) => {
    if (!result.destination) return;
    if (result.source.index === result.destination.index) return;
    if (searchQuery.trim() !== "") return;

    const items = Array.from(conversations);
    const [reorderedItem] = items.splice(result.source.index, 1);
    items.splice(result.destination.index, 0, reorderedItem);

    const destIndex = result.destination.index;
    let newOrder;

    if (items.length <= 1) return;

    if (destIndex === 0) {
      // Moved to top
      const nextItem = items[1];
      const nextOrder = nextItem.order ?? nextItem.createdAt;
      newOrder = nextOrder + 100000;
    } else if (destIndex === items.length - 1) {
      // Moved to bottom
      const prevItem = items[items.length - 2];
      const prevOrder = prevItem.order ?? prevItem.createdAt;
      newOrder = prevOrder - 100000;
    } else {
      // Moved in between
      const prevItem = items[destIndex - 1];
      const nextItem = items[destIndex + 1];
      const prevOrder = prevItem.order ?? prevItem.createdAt;
      const nextOrder = nextItem.order ?? nextItem.createdAt;
      newOrder = (prevOrder + nextOrder) / 2;
    }

    onUpdateConversation(reorderedItem.id, { order: newOrder });
  };

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(newTitle || "").trim()) return;
    const newConv: Conversation = {
      id: crypto.randomUUID(),
      title: String(newTitle || "").trim(),
      description: String(newDescription || "").trim(),
      dialogues: [],
      createdAt: Date.now(),
    };
    onAddConversation(newConv);
    setNewTitle("");
    setNewDescription("");
    setViewState("list");
  };

  
  return (
    <AnimatePresence>
      {viewState === "add" && (
        <motion.div
          key="add"
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 20 }}
          transition={{ duration: 0.3 }}
          className="w-full"
        >
          <div className="max-w-3xl mx-auto py-4 sm:py-8 px-2 sm:px-4 w-full">
            <button
              onClick={() => setViewState("list")}
              className="flex items-center gap-2 text-theme-primary/60 hover:text-theme-accent transition-colors mb-6 uppercase tracking-widest text-xs font-medium"
            >
              <ArrowLeft className="w-4 h-4" />
              Về danh sách
            </button>
            <div className="bg-theme-panel p-8 border border-theme-subtle">
              <h2 className="text-xl font-serif text-theme-primary mb-6 tracking-widest uppercase">
                Thêm chủ đề hội thoại
              </h2>
              <form onSubmit={handleAddSubmit} className="flex flex-col gap-6">
                <div className="space-y-2">
                  <label className="text-xs uppercase tracking-wider text-theme-primary/60 font-medium">
                    Tên chủ đề *
                  </label>
                  <input
                    required
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full bg-theme-base border border-theme-subtle px-4 py-3 text-theme-primary focus:outline-none focus:border-theme-accent font-serif text-xl transition-colors placeholder:text-theme-primary/40"
                    placeholder="Ví dụ: Hội thoại mua sắm..."
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs uppercase tracking-wider text-theme-primary/60 font-medium">
                    Mô tả
                  </label>
                  <textarea
                    value={newDescription}
                    onChange={(e) => setNewDescription(e.target.value)}
                    className="w-full bg-theme-base border border-theme-subtle px-4 py-3 text-theme-primary focus:outline-none focus:border-theme-accent transition-colors placeholder:text-theme-primary/40 h-24 resize-none"
                    placeholder="Mô tả nội dung hoặc bối cảnh..."
                  />
                </div>
                <button
                  type="submit"
                  disabled={!String(newTitle || "").trim()}
                  className="mt-4 bg-theme-accent hover:bg-theme-accent-hover disabled:bg-theme-active disabled:text-theme-primary/40 text-theme-inverted font-bold py-3 px-6 uppercase tracking-widest text-sm transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] text-center"
                >
                  Tạo chủ đề
                </button>
              </form>
            </div>
          </div>
        </motion.div>
      )}

      {viewState === "detail" && selectedConv && (
        <motion.div
          key="detail"
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -20 }}
          transition={{ duration: 0.3 }}
          className="w-full"
        >
          <ConversationDetail
            conversations={conversations}
            conversation={selectedConv}
            onBack={() => {
              setViewState("list");
              setSelectedConvId(null);
            }}
            onUpdate={(id, updates) => onUpdateConversation(id, updates)}
            onUpdateCard={onUpdateCard}
            onReviewCard={onReviewCard}
            onRecordReview={onRecordReview}
            mainDeck={mainDeck}
            onStartTopicReview={onStartTopicReview}
            onRemoveConversation={onRemoveConversation}
            onAddIntensiveWord={onAddIntensiveWord}
          />
        </motion.div>
      )}

      {viewState === "list" && (
        <motion.div
          key="list"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ duration: 0.3 }}
          className="w-full"
        >
          <div className="max-w-5xl mx-auto py-4 sm:py-8 px-2 sm:px-4 w-full">
            <div className="mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-serif text-theme-accent mb-2 tracking-widest uppercase">
                  Hội Thoại
                </h2>
                <span className="text-theme-primary opacity-50 text-[10px] uppercase tracking-widest">
                  {conversations.length} chủ đề hội thoại
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setIsDeleteUnlocked(!isDeleteUnlocked)}
                  className={`flex items-center justify-center p-2.5 transition-colors border ${
                    isDeleteUnlocked 
                      ? "bg-red-500/10 border-red-500/50 text-red-500" 
                      : "bg-theme-panel border-theme-subtle text-theme-primary/40 hover:text-theme-accent hover:border-theme-accent"
                  }`}
                  title={isDeleteUnlocked ? "Khóa chế độ xóa" : "Mở khóa chế độ xóa"}
                >
                  {isDeleteUnlocked ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                </button>
                <button
                  onClick={() => setViewState("add")}
                  className="flex items-center gap-2 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted px-6 py-2.5 font-bold uppercase tracking-widest text-xs transition-colors shrink-0"
                >
                  <PlusCircle className="w-4 h-4" />
                  Thêm chủ đề
                </button>
              </div>
            </div>

            <div className="mb-8 relative max-w-xl">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <Search className="h-4 w-4 text-theme-primary opacity-40" />
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-theme-panel border border-theme-subtle py-3 pl-10 pr-4 text-theme-primary placeholder-theme-primary/30 focus:outline-none focus:border-theme-accent transition-colors text-sm"
                placeholder="Tìm kiếm chủ đề..."
              />
            </div>

            {searchQuery.trim() !== "" && searchResults ? (
              searchResults.length === 0 ? (
                <div className="text-center py-20 bg-theme-panel border border-theme-subtle border-dashed">
                  <p className="text-theme-primary/50 text-sm uppercase tracking-wider">
                    Không tìm thấy kết quả nào cho "{searchQuery}"
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <h3 className="text-xs uppercase tracking-widest text-theme-primary/40 font-bold mb-2">Kết quả tìm kiếm ({searchResults.length})</h3>
                  {searchResults.map((result, idx) => (
                    <div 
                      key={idx}
                      className="bg-theme-panel border border-theme-subtle hover:border-theme-accent hover:shadow-lg p-4 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out cursor-pointer group flex flex-col gap-2"
                      onClick={() => {
                        setSelectedConvId(result.conversation.id);
                        setViewState("detail");
                      }}
                    >
                      {result.type === 'conversation' ? (
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <span className="text-[10px] bg-theme-base border border-theme-subtle px-2 py-0.5 rounded text-theme-primary/60 uppercase">Chủ đề</span>
                            <h4 className="font-serif text-lg text-theme-primary group-hover:text-theme-accent">{result.conversation.title}</h4>
                          </div>
                          {result.conversation.description && (
                            <p className="text-sm text-theme-primary/60 line-clamp-1">{result.conversation.description}</p>
                          )}
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-[10px] bg-theme-accent/10 text-theme-accent border border-theme-accent/20 px-2 py-0.5 rounded uppercase font-bold">Câu ví dụ</span>
                            <span className="text-xs text-theme-primary/40 line-clamp-1">Trong: {result.conversation.title}</span>
                          </div>
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-theme-primary font-serif text-lg">{result.dialogue.japanese}</p>
                              {(result.dialogue.hiragana || result.dialogue.romaji) && (
                                <p className="text-theme-primary/50 text-xs font-medium mt-1">
                                  {result.dialogue.hiragana} {result.dialogue.hiragana && result.dialogue.romaji && '•'} {result.dialogue.romaji}
                                </p>
                              )}
                              <p className="text-theme-primary/60 text-sm mt-1">{result.dialogue.vietnamese}</p>
                            </div>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                playAudio(e, result.dialogue.japanese, result.dialogue.audioUrl);
                              }}
                              className="p-2 text-theme-primary/40 hover:text-theme-accent transition-colors shrink-0 bg-theme-base rounded-full"
                              title="Nghe phát âm"
                            >
                              <Volume2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : conversations.length === 0 ? (
              <div className="text-center py-20 bg-theme-panel border border-theme-subtle border-dashed">
                <p className="text-theme-primary/50 text-sm uppercase tracking-wider">
                  Chưa có chủ đề hội thoại nào.
                </p>
              </div>
            ) : (
              <DragDropContext onDragEnd={handleConvDragEnd}>
                <Droppable droppableId="conversation-list" direction="vertical">
                  {(provided) => (
                    <div 
                      className="flex flex-col gap-4 relative"
                      {...provided.droppableProps}
                      ref={provided.innerRef}
                    >
                      <AnimatePresence>
                        {conversations.map((conv, index) => (
                          <Draggable key={conv.id} draggableId={conv.id} index={index}>
                            {(provided, snapshot) => (
                              <div
                                ref={provided.innerRef}
                                {...provided.draggableProps}
                                {...provided.dragHandleProps}
                                style={{
                                  ...provided.draggableProps.style,
                                  ...(snapshot.isDragging ? { zIndex: 50, scale: 1.05, opacity: 0.9 } : {})
                                }}
                                className="h-full"
                              >
                                <motion.div
                                  initial={{ opacity: 0, y: 15 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  exit={{ opacity: 0, scale: 0.9 }}
                                  className="group bg-theme-panel border border-theme-subtle hover:border-theme-accent hover:shadow-xl hover:-translate-y-1 hover:shadow-theme-accent/10 p-6 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out cursor-pointer relative flex flex-col h-full overflow-hidden"
                                  onClick={() => {
                                    setSelectedConvId(conv.id);
                                    setViewState("detail");
                                  }}
                                >
                                  {/* Beautiful background accent */}
                                  <div className="absolute -right-12 -top-12 w-32 h-32 bg-theme-accent/5 rounded-full blur-2xl group-hover:bg-theme-accent/10 transition-colors duration-500 pointer-events-none"></div>
                                  <div className="flex items-start justify-between gap-4 mb-4 relative z-10">
                                    <h3 className="font-serif text-xl text-theme-primary group-hover:text-theme-accent transition-colors">
                                      {conv.title}
                                    </h3>
                                    <div className="text-xs text-theme-primary/40 font-mono tracking-wider shrink-0 mt-1">
                                      {new Date(conv.createdAt).toLocaleDateString()}
                                    </div>
                                  </div>
                                  
                                  {conv.description && (
                                    <p className="text-theme-primary/60 text-sm mb-6 line-clamp-2">
                                      {conv.description}
                                    </p>
                                  )}

                                  <div className="flex items-center justify-between mt-auto">
                                    <span className="text-xs font-bold uppercase tracking-widest text-theme-primary/40 group-hover:text-theme-accent/60 transition-colors">
                                      {conv.dialogues.length} CÂU
                                    </span>
                                    
                                    <div className="flex items-center gap-2">
                                      {isDeleteUnlocked && (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setConfirmingDeleteId(conv.id);
                                          }}
                                          className="p-2 text-theme-primary/40 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                                          title="Xóa chủ đề"
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      )}
                                      <ArrowRight className="w-5 h-5 text-theme-primary/20 group-hover:text-theme-accent transition-colors" />
                                    </div>
                                  </div>
                                </motion.div>
                              </div>
                            )}
                          </Draggable>
                        ))}
                        {confirmingDeleteId && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setConfirmingDeleteId(null)} />
          <div className="bg-theme-panel border border-theme-subtle rounded-xl shadow-2xl p-6 w-full max-w-md relative z-10 flex flex-col">
            <h3 className="text-xl font-serif text-theme-primary mb-4 text-red-500">Xóa chủ đề?</h3>
            <p className="text-theme-primary/70 mb-6">Bạn có chắc chắn muốn xóa chủ đề này không? Toàn bộ các câu hội thoại bên trong sẽ bị mất.</p>
            <div className="flex gap-3 justify-end mt-2">
              <button onClick={() => setConfirmingDeleteId(null)} className="px-4 py-2 text-theme-primary/60 hover:text-theme-primary text-sm uppercase tracking-wider">Hủy</button>
              <button 
                onClick={() => {
                  onRemoveConversation(confirmingDeleteId);
                  setConfirmingDeleteId(null);
                }}
                className="bg-red-500 text-white px-6 py-2 rounded font-bold uppercase tracking-widest text-sm hover:bg-red-600"
              >
                Xóa
              </button>
            </div>
          </div>
        </div>
      )}
    </AnimatePresence>
                      {provided.placeholder}
                    </div>
                  )}
                </Droppable>
              </DragDropContext>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}



function ConversationDetail({
  conversation,
  conversations,
  onBack,
  onUpdate,
  onUpdateCard,
  onReviewCard,
  onRecordReview,
  mainDeck,
  onStartTopicReview,
  onRemoveConversation,
  onAddIntensiveWord,
}: {
  conversation: Conversation;
  conversations: Conversation[];
  onBack: () => void;
  onUpdate: (id: string, updates: Partial<Conversation>) => void;
  onUpdateCard?: (id: string, updates: Partial<KanjiCard>) => void;
  onReviewCard?: (id: string, grade: 'forgot' | 'hard' | 'good' | 'easy') => void;
  onRecordReview?: (isCorrect: boolean) => void;
  mainDeck: KanjiCard[];
  onStartTopicReview?: (topicDeck: any[]) => void;
  onRemoveConversation: (id: string) => void;
  onAddIntensiveWord?: (word: any) => void;
}) {
  const isAdmin = auth.currentUser?.email === 'nguyenthetrung200126@gmail.com';
  const [newJp, setNewJp] = useState("");
  const [newHira, setNewHira] = useState("");
  const [newRomaji, setNewRomaji] = useState("");
  const [newVietnamese, setNewVietnamese] = useState("");
  const [newExplanation, setNewExplanation] = useState("");
  const [isAdding, setIsAdding] = useState(false);

  const [duplicateWarningId, setDuplicateWarningId] = useState<string | null>(null);
  const [highlightedExampleId, setHighlightedExampleId] = useState<string | null>(null);
  
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (String(newJp || "").trim()) {
      const existing = conversation.dialogues.find(
        (d) => normalizeSentence(d.japanese) === normalizeSentence(newJp)
      );
      setDuplicateWarningId(existing ? existing.id : null);
    } else {
      setDuplicateWarningId(null);
    }
  }, [newJp, conversation.dialogues]);


  const [editJp, setEditJp] = useState("");
  const [editHira, setEditHira] = useState("");
  const [editRomaji, setEditRomaji] = useState("");
  const [editVietnamese, setEditVietnamese] = useState("");
  const [editExplanation, setEditExplanation] = useState("");

  useEffect(() => {
    if (editingId && String(editJp || "").trim()) {
      const existing = conversation.dialogues.find(
        (d) => d.id !== editingId && normalizeSentence(d.japanese) === normalizeSentence(editJp)
      );
      setDuplicateWarningId(existing ? existing.id : null);
    } else {
      if (!String(newJp || "").trim()) {
        setDuplicateWarningId(null);
      }
    }
  }, [editJp, editingId, conversation.dialogues, newJp]);

  const [expandedExplanationId, setExpandedExplanationId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [movingDialogueId, setMovingDialogueId] = useState<string | null>(null);

  const handleMoveDialogue = (dialogue: DialogueSentence, targetConversationId: string) => {
    if (!targetConversationId) return;
    const targetConv = conversations.find(c => c.id === targetConversationId);
    if (!targetConv) return;
    
    // update target
    onUpdate(targetConv.id, {
      dialogues: [...(targetConv.dialogues || []), dialogue]
    });
    // update source
    onUpdate(conversation.id, {
      dialogues: (conversation.dialogues || []).filter(d => d.id !== dialogue.id)
    });
    setMovingDialogueId(null);
  };

  const [deleteEnabled, setDeleteEnabled] = useState(false);
  const [confirmingConvert, setConfirmingConvert] = useState(false);
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);
  const [isEditingMetadata, setIsEditingMetadata] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const audioInputRef = React.useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    if (conversation.audioUrl) {
      if (conversation.audioUrl.startsWith('firestore:') && auth.currentUser) {
        const audioId = conversation.audioUrl.split(':')[1];
        getDoc(doc(db, 'global_audio', audioId)).then((docSnap) => {
           if (docSnap.exists() && active) {
              setAudioUrl(docSnap.data().data);
           }
        }).catch(err => console.error("Failed to load audio from firestore", err));
      } else {
        setAudioUrl(conversation.audioUrl);
      }
    } else if (conversation.hasAudio) {
      localforage.getItem<Blob>(`audio_${conversation.id}`).then((blob) => {
        if (blob && active) {
          setAudioUrl(URL.createObjectURL(blob));
        }
      });
    }
    return () => {
      active = false;
    };
  }, [conversation.id, conversation.hasAudio, conversation.audioUrl]);

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setIsUploadingAudio(true);
      try {
        let uploadedToStorage = false;
        if (auth.currentUser) {
          try {
            const base64 = await fileToBase64(file);
            // Save to Firestore instead of Storage
            const audioDocRef = doc(db, 'global_audio', conversation.id);
            await setDoc(audioDocRef, { data: base64, createdAt: Date.now() });
            onUpdate(conversation.id, { hasAudio: true, audioUrl: 'firestore:' + conversation.id });
            setAudioUrl(base64);
            uploadedToStorage = true;
          } catch (storageErr) {
            console.warn("Firestore audio upload failed, falling back to local", storageErr);
          }
        }
        
        if (!uploadedToStorage) {
          await localforage.setItem(`audio_${conversation.id}`, file);
          const url = URL.createObjectURL(file);
          onUpdate(conversation.id, { hasAudio: true, audioUrl: null });
          setAudioUrl(url);
        }
      } catch (err) {
        console.error("Upload error", err);
      }
      setIsUploadingAudio(false);
    }
    if (e.target) {
        e.target.value = '';
    }
  };
  
  const handleRemoveAudio = async () => {
    if (auth.currentUser && conversation.audioUrl) {
      try {
        if (conversation.audioUrl.startsWith('firestore:')) {
           const audioId = conversation.audioUrl.split(':')[1];
           await deleteDoc(doc(db, 'global_audio', audioId));
        } else {
           const storageRef = ref(storage, `users/${auth.currentUser.uid}/conversations/${conversation.id}/audio.mp3`);
           await deleteObject(storageRef);
        }
      } catch (e) {
        console.error("Delete error", e);
      }
    } else {
      await localforage.removeItem(`audio_${conversation.id}`);
    }
    if (audioUrl && !audioUrl.startsWith('http')) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    onUpdate(conversation.id, { hasAudio: false, audioUrl: null });
  };

  const [editTitle, setEditTitle] = useState(conversation.title);
  const [editDescription, setEditDescription] = useState(conversation.description || "");
  const [viewMode, setViewMode] = useState<"list" | "slideshow" | "review_vocab">("list");
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);

  const handleSaveMetadata = () => {
    if (!String(editTitle || "").trim()) return;
    onUpdate(conversation.id, { title: editTitle, description: editDescription });
    setIsEditingMetadata(false);
  };
  const playAudio = (e: React.MouseEvent, text: string, audioUrl?: string | null) => {
    e.stopPropagation();
    if (audioUrl) {
      playAudioUrl(audioUrl);
      return;
    }
    playTTS(text);
  };
  const [isCopied, setIsCopied] = useState(false);

  const handleExportWord = async () => {
    const children: Paragraph[] = [
      new Paragraph({
        text: conversation.title,
        heading: HeadingLevel.TITLE,
        alignment: AlignmentType.CENTER,
      }),
      new Paragraph({
        text: conversation.description || "",
        alignment: AlignmentType.CENTER,
        spacing: { after: 400 },
      }),
    ];

    conversation.dialogues.forEach((d, index) => {
      // 1. Japanese sentence with coloring
      const tokens = tokenizeExampleText(d.japanese, "", mainDeck);
      const jpRuns = tokens.map(t => {
        let color = undefined;
        if (t.status === 'good') color = "008000"; // Green
        else if (t.status === 'bad' || t.status === 'new') color = "FF0000"; // Red
        
        return new TextRun({
          text: t.text,
          color: color,
          bold: t.status !== 'neutral',
          size: 28, // 14pt
        });
      });
      
      children.push(new Paragraph({
        children: [
          new TextRun({ text: `${index + 1}. `, bold: true, size: 28 }),
          ...jpRuns
        ],
        spacing: { before: 200 }
      }));

      // 2. Hiragana
      if (d.hiragana) {
        children.push(new Paragraph({
          children: [new TextRun({ text: d.hiragana, size: 24 })]
        }));
      }

      // 3. Romaji
      if (d.romaji) {
        children.push(new Paragraph({
          children: [new TextRun({ text: d.romaji, size: 22, italics: true, color: "666666" })]
        }));
      }

      // 4. Vietnamese
      if (d.vietnamese) {
        children.push(new Paragraph({
          children: [new TextRun({ text: d.vietnamese, size: 24 })],
          spacing: { after: 200 }
        }));
      } else {
        children.push(new Paragraph({ spacing: { after: 200 } }));
      }
    });

    const doc = new Document({
      sections: [{
        properties: {},
        children: children,
      }]
    });

    const blob = await Packer.toBlob(doc);
    const now = getVietnamDate();
    const dateStr = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}_${String(now.getHours()).padStart(2,'0')}${String(now.getMinutes()).padStart(2,'0')}`;
    saveAs(blob, `${conversation.title}_${dateStr}.docx`);
  };

  const [copiedDialogueId, setCopiedDialogueId] = useState<string | null>(null);

  const handleCopyAllJapanese = () => {
    const textToCopy = conversation.dialogues
      .map((d, index) => `${index + 1}. ${d.japanese}`)
      .join("\n");
    navigator.clipboard.writeText(textToCopy).then(() => {
      setIsCopied(true);
      notify.success("Đã sao chép toàn bộ câu tiếng Nhật!");
      setTimeout(() => setIsCopied(false), 2000);
    });
  };

  const handleAddDialogue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(newJp || "").trim()) return;

    const existingDialogue = conversation.dialogues.find(
      (d) => normalizeSentence(d.japanese) === normalizeSentence(newJp)
    );

    if (existingDialogue) {
      setDuplicateWarningId(existingDialogue.id);
      return;
    }

    const newDialogue: DialogueSentence = {
      id: crypto.randomUUID(),
      japanese: String(newJp || "").trim(),
      hiragana: String(newHira || "").trim(),
      romaji: String(newRomaji || "").trim(),
      vietnamese: String(newVietnamese || "").trim(),
      explanation: String(newExplanation || "").trim(),
    };

    onUpdate(conversation.id, {
      dialogues: [newDialogue, ...conversation.dialogues],
    });

    setNewJp("");
    setNewHira("");
    setNewRomaji("");
    setNewVietnamese("");
    setNewExplanation("");
    setIsAdding(true); // keep it open
  };

  const handleRemoveDialogue = (id: string) => {
    onUpdate(conversation.id, {
      dialogues: (conversation.dialogues || []).filter((d) => d.id !== id),
    });
    setConfirmingDeleteId(null);
  };

  const startEditing = (dialogue: DialogueSentence) => {
    setEditingId(dialogue.id);
    setEditJp(dialogue.japanese);
    setEditHira(dialogue.hiragana || "");
    setEditRomaji(dialogue.romaji || "");
    setEditVietnamese(dialogue.vietnamese || "");
    setEditExplanation(dialogue.explanation || "");
  };

  
  const handleUpdateDialogueField = (id: string, updates: Partial<DialogueSentence>) => {
    onUpdate(conversation.id, {
      dialogues: conversation.dialogues.map(d => d.id === id ? { ...d, ...updates } : d)
    });
  };

  const handleUpdateDialogue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(editJp || "").trim() || !editingId) return;

    const existingDialogue = conversation.dialogues.find(
      (d) => d.id !== editingId && normalizeSentence(d.japanese) === normalizeSentence(editJp)
    );

    if (existingDialogue) {
      setDuplicateWarningId(existingDialogue.id);
      return;
    }

    onUpdate(conversation.id, {
      dialogues: conversation.dialogues.map(d => 
        d.id === editingId 
          ? {
              ...d,
              japanese: String(editJp || "").trim(),
              hiragana: String(editHira || "").trim(),
              romaji: String(editRomaji || "").trim(),
              vietnamese: String(editVietnamese || "").trim(),
              explanation: String(editExplanation || "").trim(),
            }
          : d
      )
    });
    setEditingId(null);
  };

  const handleDragEnd = (result: DropResult) => {
    if (!result.destination) return;
    const newDialogues = Array.from(conversation.dialogues);
    const [reorderedItem] = newDialogues.splice(result.source.index, 1);
    newDialogues.splice(result.destination.index, 0, reorderedItem);
    
    onUpdate(conversation.id, {
      dialogues: newDialogues,
    });
  };

  return (
    <div className="max-w-3xl mx-auto py-4 sm:py-8 px-2 sm:px-4 w-full">
      <button
        onClick={onBack}
        className="flex items-center gap-2 text-theme-primary/60 hover:text-theme-accent transition-colors w-fit mb-6"
      >
        <ArrowLeft className="w-4 h-4" />
        <span className="text-xs font-medium tracking-wider uppercase">
          Về danh sách
        </span>
      </button>

      <div className="bg-theme-panel border-b border-theme-subtle p-4 md:p-6 mb-6">
        <div className="flex flex-col gap-4">
          <div className="flex justify-between items-start">
            <div className="flex-1 mr-4">

          {/* Audio Section */}
          <div className="mt-4 p-4 border border-theme-subtle bg-theme-base rounded-xl">
             <div className="flex items-center gap-4">
                <input 
                  type="file" 
                  accept="audio/*,.mp3,.wav,.m4a" 
                  ref={audioInputRef} 
                  onChange={handleUploadAudio} 
                  className="sr-only" 
                  id="upload-audio-btn" 
                />
                {!audioUrl ? (
                  <button 
                    onClick={() => audioInputRef.current?.click()} 
                    className="flex items-center gap-2 px-4 py-2 bg-theme-accent text-theme-inverted rounded-lg font-semibold text-sm hover:bg-theme-accent-hover transition-colors disabled:opacity-50"
                    disabled={isUploadingAudio}
                  >
                    <Volume2 className="w-4 h-4" />
                    {isUploadingAudio ? 'Uploading...' : 'Upload MP3'}
                  </button>
                ) : (
                  <div className="flex-1 flex items-center gap-3 sm:gap-4 flex-wrap min-w-0">
                    <audio controls src={audioUrl} className="h-10 flex-1 min-w-0 w-full sm:w-auto sm:min-w-[240px]" />
                    <button 
                      onClick={handleRemoveAudio}
                      className="flex items-center gap-2 px-3 py-1.5 border border-red-500/20 text-red-500 rounded hover:bg-red-500/10 transition-colors text-xs font-medium uppercase tracking-wider"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Xóa Audio
                    </button>
                  </div>
                )}
             </div>
          </div>

              {isEditingMetadata ? (
                <div className="flex flex-col gap-3">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full bg-theme-base border border-theme-subtle px-3 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent text-xl md:text-2xl font-serif"
                    placeholder="Tiêu đề hội thoại"
                  />
                  <textarea
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    className="w-full bg-theme-base border border-theme-subtle px-3 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent text-sm resize-none"
                    placeholder="Mô tả..."
                    rows={2}
                  />
                  <div className="flex gap-2">
                    <button
                      onClick={handleSaveMetadata}
                      className="px-4 py-2 bg-theme-accent text-theme-inverted text-xs uppercase tracking-widest font-bold rounded-sm hover:bg-theme-accent-hover transition-colors"
                    >
                      Lưu
                    </button>
                    <button
                      onClick={() => {
                        setIsEditingMetadata(false);
                        setEditTitle(conversation.title);
                        setEditDescription(conversation.description || "");
                      }}
                      className="px-4 py-2 border border-theme-subtle text-theme-primary/60 text-xs uppercase tracking-widest font-bold rounded-sm hover:bg-theme-hover transition-colors"
                    >
                      Hủy
                    </button>
                  </div>
                </div>
              ) : (
                <div className="group relative pr-8">
                  <h1 className="text-xl md:text-2xl font-serif text-theme-primary mb-1 break-words">
                    {conversation.title}
                  </h1>
                  {conversation.description && (
                    <div className="mt-1">
                      <p className={`text-theme-primary/60 text-xs md:text-sm italic whitespace-pre-wrap ${!isDescriptionExpanded ? "line-clamp-2" : ""}`}>
                        {conversation.description}
                      </p>
                      {(conversation.description.length > 100 || conversation.description.split('\n').length > 2) && (
                        <button 
                          onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                          className="text-[10px] uppercase tracking-widest text-theme-accent opacity-80 hover:opacity-100 transition-opacity mt-2 font-bold"
                        >
                          {isDescriptionExpanded ? "Thu gọn" : "Xem thêm"}
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    onClick={() => setIsEditingMetadata(true)}
                    className="absolute top-0 right-0 p-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity text-theme-primary/50 hover:text-theme-accent cursor-pointer"
                    title="Chỉnh sửa thông tin hội thoại"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          </div>
          
          <div className="flex flex-wrap items-center gap-2">
            {onStartTopicReview && conversation.dialogues.length > 0 && (
              <button
                onClick={() => {
                  const topicDeck = [{
                    id: conversation.id,
                    word: conversation.title,
                    reading: '',
                    category: 'Conversation',
                    explanation: conversation.description || '',
                    createdAt: conversation.createdAt,
                    examples: conversation.dialogues.map(d => ({
                      id: d.id,
                      sentence: d.japanese,
                      reading: d.hiragana,
                      romaji: d.romaji,
                      translation: d.vietnamese,
                      specialNote: d.explanation,
                      jaToViMastered: d.jaToViMastered,
                      viToJaMastered: d.viToJaMastered,
                      jaToViNextReviewDate: d.jaToViNextReviewDate,
                      viToJaNextReviewDate: d.viToJaNextReviewDate,
                      jaToViInterval: d.jaToViInterval,
                      viToJaInterval: d.viToJaInterval,
                      jaToViFailCount: d.jaToViFailCount,
                      viToJaFailCount: d.viToJaFailCount,
                      jaToViRepetition: d.jaToViRepetition,
                      viToJaRepetition: d.viToJaRepetition,
                      jaToViEaseFactor: d.jaToViEaseFactor,
                      viToJaEaseFactor: d.viToJaEaseFactor
                    }))
                  }];
                  onStartTopicReview(topicDeck);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-theme-primary text-theme-base rounded-sm text-[10px] font-bold uppercase tracking-widest hover:bg-theme-accent transition-colors shrink-0"
              >
                <Eye className="w-3 h-3" />
                <span>Ôn câu ví dụ</span>
              </button>
            )}
            <div className="flex bg-theme-base border border-theme-subtle rounded p-0.5 gap-0.5 overflow-x-auto no-scrollbar">
              <button
                onClick={() => setViewMode("list")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-colors rounded-sm font-bold tracking-widest uppercase text-[10px] shrink-0 ${
                  viewMode === "list"
                    ? "bg-theme-accent text-theme-inverted"
                    : "text-theme-primary/50 hover:text-theme-primary hover:bg-theme-hover"
                }`}
                title="Chế độ danh sách"
              >
                <List className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Danh sách</span>
              </button>
              <button
                onClick={() => setViewMode("slideshow")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-colors rounded-sm font-bold tracking-widest uppercase text-[10px] shrink-0 ${
                  viewMode === "slideshow"
                    ? "bg-theme-accent text-theme-inverted"
                    : "text-theme-primary/50 hover:text-theme-primary hover:bg-theme-hover"
                }`}
                title="Chế độ trình chiếu"
              >
                <Presentation className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Trình chiếu</span>
              </button>
              <button
                onClick={() => setViewMode("review_vocab")}
                className={`flex items-center gap-1.5 px-3 py-1.5 transition-colors rounded-sm font-bold tracking-widest uppercase text-[10px] shrink-0 ${
                  viewMode === "review_vocab"
                    ? "bg-theme-accent text-theme-inverted"
                    : "text-theme-primary/50 hover:text-theme-primary hover:bg-theme-hover"
                }`}
                title="Ôn tập từ vựng"
              >
                <Brain className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Học từ</span>
              </button>
            </div>

            <div className="flex-1" />

            <button
              onClick={() => setConfirmingConvert(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] border rounded shrink-0 bg-theme-base text-theme-primary/60 border-theme-subtle hover:text-theme-primary hover:border-theme-primary/60"
              title="Chuyển thành Chuyên đề"
            >
              <Brain className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Chuyển sang Chuyên đề</span>
            </button>
            <button
              onClick={handleExportWord}
              className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] border rounded shrink-0 bg-theme-base text-theme-primary/60 border-theme-subtle hover:text-theme-primary hover:border-theme-primary/60"
              title="Xuất ra file Word"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Xuất Word</span>
            </button>

            <button
              onClick={handleCopyAllJapanese}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] border rounded shrink-0 ${
                isCopied
                  ? "bg-theme-accent/10 text-theme-accent border-theme-accent/30"
                  : "bg-theme-base text-theme-primary/60 border-theme-subtle hover:text-theme-primary hover:border-theme-primary/60"
              }`}
              title="Copy toàn bộ tiếng Nhật"
            >
              {isCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isCopied ? "Đã copy" : "Copy"}</span>
            </button>

            {viewMode === "list" && (
              <button
                onClick={() => {
                  setDeleteEnabled(!deleteEnabled);
                  setConfirmingDeleteId(null);
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-[10px] uppercase tracking-wider font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] border rounded shrink-0 ${
                  deleteEnabled 
                    ? "bg-red-500/10 text-red-500 border-red-500/30 hover:bg-red-500/20 hover:border-red-500" 
                    : "bg-theme-base text-theme-primary/60 border-theme-subtle hover:text-theme-primary hover:border-theme-primary/60"
                }`}
              >
                {deleteEnabled ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{deleteEnabled ? "Tắt sửa" : "Sửa"}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {viewMode === "list" ? (
        <DragDropContext onDragEnd={handleDragEnd}>
          <Droppable droppableId="conversation-dialogues">
            {(provided) => (
              <div
                {...provided.droppableProps}
                ref={provided.innerRef}
                className="space-y-4 mb-8"
              >
                {conversation.dialogues.map((dialogue, index) => (
                  <Draggable
                    // @ts-ignore
                    key={dialogue.id}
                    draggableId={dialogue.id}
                    index={index}
                    isDragDisabled={editingId === dialogue.id || deleteEnabled}
                  >
                    {(provided, snapshot) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.draggableProps}
                        style={provided.draggableProps.style}
                        className={`relative rounded-lg border ${snapshot.isDragging ? "border-theme-accent shadow-2xl z-50" : "border-theme-subtle hover:z-40 focus-within:z-40"} bg-theme-panel group mb-4`}
                      >
                        <div className={`p-3 sm:p-4 relative z-10 w-full min-h-full ${editingId !== dialogue.id ? "pl-10 sm:pl-14" : ""}`}>
                          {editingId !== dialogue.id && !deleteEnabled && (
                            <div
                              {...provided.dragHandleProps}
                              className="absolute left-0 top-0 bottom-0 w-9 sm:w-12 flex items-center justify-center cursor-grab active:cursor-grabbing text-theme-primary/30 hover:text-theme-accent transition-colors z-20 border-r border-theme-subtle"
                            >
                              <GripVertical className="w-4 h-4 sm:w-5 sm:h-5" />
                            </div>
                          )}
                          
                          {editingId === dialogue.id ? (
                            <form onSubmit={handleUpdateDialogue} className="space-y-4">
                              <div className="flex items-center gap-2 mb-2">
                                 <span className="text-theme-accent text-xs font-bold uppercase tracking-widest">Sửa câu {index + 1}</span>
                              </div>
                              {duplicateWarningId && (
                                <div className="bg-red-500/10 border border-red-500/30 text-red-500 p-4 rounded-lg flex items-start gap-3 mb-4">
                                  <Info className="w-5 h-5 shrink-0 mt-0.5" />
                                  <div>
                                    <p className="font-medium text-sm mb-1">Câu thoại này đã tồn tại!</p>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const el = document.getElementById(`dialogue-${duplicateWarningId}`);
                                        if (el) {
                                          el.scrollIntoView({ behavior: "smooth", block: "center" });
                                          setHighlightedExampleId(duplicateWarningId);
                                          setTimeout(() => setHighlightedExampleId(null), 3000);
                                        }
                                      }}
                                      className="text-xs underline text-red-700 dark:text-red-300 hover:text-red-900 dark:hover:text-red-200 transition-colors cursor-pointer"
                                    >
                                      Nhấn vào đây để xem câu hiện có
                                    </button>
                                  </div>
                                </div>
                              )}
                              <div className="space-y-2">
                                <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">Tiếng Nhật *</label>
                                <input required type="text" value={editJp} onChange={(e) => setEditJp(e.target.value)} className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors" />
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                                <div className="space-y-2">
                                  <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">Phiên âm Hiragana</label>
                                  <input type="text" value={editHira} onChange={(e) => setEditHira(e.target.value)} className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors" />
                                </div>
                                <div className="space-y-2">
                                  <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">Phiên âm Romaji</label>
                                  <input type="text" value={editRomaji} onChange={(e) => setEditRomaji(e.target.value)} className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors" />
                                </div>
                              </div>
                              <div className="space-y-2">
                                <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">Nghĩa tiếng Việt</label>
                                <input type="text" value={editVietnamese} onChange={(e) => setEditVietnamese(e.target.value)} className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors" />
                              </div>
                              <div className="space-y-2">
                                <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">Giải thích chi tiết</label>
                                <textarea value={editExplanation} onChange={(e) => setEditExplanation(e.target.value)} className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors h-24 resize-none" placeholder="Giải thích chi tiết ngữ pháp, từ vựng..." />
                              </div>
                              <div className="flex gap-3 pt-2">
                                <button type="submit" disabled={!String(editJp || "").trim()} className="bg-theme-accent hover:bg-theme-accent-hover disabled:bg-theme-active disabled:text-theme-primary/40 text-theme-inverted font-bold py-2 px-6 uppercase tracking-widest text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex-1 flex items-center justify-center gap-2">
                                  <Check className="w-4 h-4" /> Lưu
                                </button>
                                <button type="button" onClick={() => setEditingId(null)} className="text-theme-primary/60 hover:text-theme-primary px-4 py-2 uppercase tracking-wider text-xs transition-colors flex-1 border border-theme-subtle hover:border-theme-primary/30 flex items-center justify-center gap-2">
                                  <X className="w-4 h-4" /> Hủy
                                </button>
                              </div>
                            </form>
                          ) : (
                            <div className="flex gap-4 flex-col">
                              <div className="flex gap-2.5 sm:gap-4">
                                <div className="shrink-0 text-theme-primary/35 font-serif text-base sm:text-xl mt-1">
                                  {String(index + 1).padStart(2, "0")}
                                </div>
                                <HighlightProvider><div className="flex-1 min-w-0 space-y-1">
                                  <div className="flex items-start gap-1.5 sm:gap-2">
                                    <p className="text-base sm:text-lg text-theme-primary font-serif flex-1 min-w-0 break-words">
                                      {renderExampleHighlight(dialogue.japanese, "", mainDeck, undefined, conversation.vocabScores)}
                                    </p>
                                    <button
                                      onClick={(e) => playAudio(e, dialogue.japanese, dialogue.audioUrl)}
                                      className="p-1.5 text-theme-primary/50 hover:text-theme-accent transition-colors opacity-100 sm:opacity-0 sm:group-hover:opacity-100 shrink-0 mt-0.5 cursor-pointer"
                                      title="Nghe câu hội thoại"
                                    >
                                      <Volume2 className="w-4 h-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        navigator.clipboard.writeText(dialogue.japanese);
                                        setCopiedDialogueId(dialogue.id);
                                        notify.success('Đã sao chép câu hội thoại!');
                                        setTimeout(() => {
                                          setCopiedDialogueId(prev => prev === dialogue.id ? null : prev);
                                        }, 2000);
                                      }}
                                      className="p-1.5 text-theme-primary/50 hover:text-theme-accent transition-colors opacity-100 sm:opacity-0 sm:group-hover:opacity-100 shrink-0 mt-0.5 cursor-pointer"
                                      title="Copy câu hội thoại"
                                    >
                                      {copiedDialogueId === dialogue.id ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                                    </button>
                                  </div>
                                  {dialogue.hiragana && (
                                    <p className="text-sm text-theme-primary/80 break-words">
                                      <RelatedHighlight text={dialogue.hiragana} type="hiragana" />
                                    </p>
                                  )}
                                  {dialogue.romaji && (
                                    <p className="text-xs text-theme-primary/50 font-mono break-words">
                                      <RelatedHighlight text={dialogue.romaji} type="romaji" />
                                    </p>
                                  )}
                                  {dialogue.vietnamese && (
                                    <p className="text-sm text-theme-primary/70 mt-1 italic border-l-2 border-theme-primary/20 pl-2 break-words">
                                      <HighlightVietnamese text={dialogue.vietnamese || ""} />
                                    </p>
                                  )}
                                  <SentenceAudio conversationId={conversation.id} dialogue={dialogue} onUpdateDialogue={handleUpdateDialogueField} />
                                </div></HighlightProvider>
                                <div className="flex flex-col gap-1 sm:gap-2 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] self-start relative z-20 shrink-0">
                                  
                                  <button
                                    onClick={() => setMovingDialogueId(movingDialogueId === dialogue.id ? null : dialogue.id)}
                                    className={`p-2 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${movingDialogueId === dialogue.id ? 'text-theme-accent' : 'text-theme-primary/40 hover:text-theme-accent'}`}
                                    title="Chuyển sang chủ đề khác"
                                  >
                                    <ArrowRightLeft className="w-4 h-4" />
                                  </button>

                                  <button
                                    onClick={() => startEditing(dialogue)}
                                    className="p-2 text-theme-primary/40 hover:text-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]"
                                    title="Sửa câu"
                                  >
                                    <Edit2 className="w-4 h-4" />
                                  </button>
                                  {dialogue.explanation && (
                                    <button
                                      onClick={() => setExpandedExplanationId(expandedExplanationId === dialogue.id ? null : dialogue.id)}
                                      className={`p-2 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${expandedExplanationId === dialogue.id ? 'text-theme-accent' : 'text-theme-primary/40 hover:text-theme-accent'}`}
                                      title="Giải thích chi tiết"
                                    >
                                      <Info className="w-4 h-4" />
                                    </button>
                                  )}
                                  {deleteEnabled && (
                                    confirmingDeleteId === dialogue.id ? (
                                      <div className="flex flex-col gap-2 bg-red-500/10 p-1 rounded">
                                        <button
                                          onClick={() => handleRemoveDialogue(dialogue.id)}
                                          className="p-1.5 text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200 bg-red-500/20 rounded transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]"
                                          title="Xác nhận xóa"
                                        >
                                          <Check className="w-4 h-4" />
                                        </button>
                                        <button
                                          onClick={() => setConfirmingDeleteId(null)}
                                          className="p-1.5 text-theme-primary/60 hover:text-theme-primary bg-theme-primary/10 rounded transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]"
                                          title="Hủy"
                                        >
                                          <X className="w-4 h-4" />
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        onClick={() => setConfirmingDeleteId(dialogue.id)}
                                        className="p-2 text-theme-primary/40 hover:text-red-500 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]"
                                        title="Xóa câu"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    )
                                  )}
                                </div>
                              </div>
                              
                              {/* Detailed Explanation Section */}
                              <AnimatePresence>
                                
                              

                              {expandedExplanationId === dialogue.id && dialogue.explanation && (
                                  <motion.div
                                    initial={{ height: 0, opacity: 0 }}
                                    animate={{ height: "auto", opacity: 1 }}
                                    exit={{ height: 0, opacity: 0 }}
                                    className="overflow-hidden"
                                  >
                                    <div className="mt-4 p-5 bg-theme-accent/[0.04] border border-theme-accent/20 rounded-xl relative">
                                      <div className="absolute top-0 right-0 p-4 opacity-10">
                                        <Lightbulb className="w-12 h-12 text-theme-accent" />
                                      </div>
                                      <div className="flex items-center gap-2 mb-3 relative z-10">
                                        <Lightbulb className="w-4 h-4 text-theme-accent" />
                                        <h4 className="text-xs font-bold uppercase tracking-widest text-theme-accent">
                                          Góc học tập
                                        </h4>
                                      </div>
                                      <div className="relative z-10 text-[15px] text-theme-primary/80 leading-relaxed font-serif markdown-body whitespace-pre-wrap">
                                        <Markdown>{dialogue.explanation}</Markdown>
                                      </div>
                                    </div>
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </Draggable>
                ))}
                {provided.placeholder}
              </div>
            )}
          </Droppable>
        </DragDropContext>
      ) : viewMode === "review_vocab" ? (
        <div className="mb-8">
          <ConversationVocabReview conversation={conversation} mainDeck={mainDeck} onUpdate={onUpdate} onRecordReview={onRecordReview} />
        </div>
      ) : (
        <div className="mb-8">
          {conversation.dialogues.length > 0 ? (
            <div className="relative border border-theme-subtle bg-theme-panel px-11 py-8 sm:p-8 min-h-[300px] flex flex-col rounded-xl shadow-lg">
              <div className="flex-1 shrink-0 min-h-0" />
              <div className="absolute top-4 left-4 text-theme-primary/30 font-serif text-xl">
                {String(currentSlideIndex + 1).padStart(2, "0")} / {String(conversation.dialogues.length).padStart(2, "0")}
              </div>
              <HighlightProvider><div className="space-y-6 max-w-2xl mx-auto w-full text-center mt-6">
                <p className="text-3xl md:text-4xl text-theme-primary font-serif leading-relaxed">
                  {renderExampleHighlight(conversation.dialogues[currentSlideIndex].japanese, "", mainDeck, undefined, conversation.vocabScores)}
                </p>
                {conversation.dialogues[currentSlideIndex].hiragana && (
                  <p className="text-xl text-theme-primary/80">
                    <RelatedHighlight text={conversation.dialogues[currentSlideIndex].hiragana} type="hiragana" />
                  </p>
                )}
                {conversation.dialogues[currentSlideIndex].romaji && (
                  <p className="text-lg text-theme-primary/50 font-mono tracking-wider">
                    <RelatedHighlight text={conversation.dialogues[currentSlideIndex].romaji} type="romaji" />
                  </p>
                )}
                {conversation.dialogues[currentSlideIndex].vietnamese && (
                  <p className="text-xl text-theme-primary/70 italic mt-4">
                    <HighlightVietnamese text={conversation.dialogues[currentSlideIndex].vietnamese || ""} />
                  </p>
                )}
              </div></HighlightProvider>
              <div className="flex justify-center mt-6">
                <SentenceAudio 
                  conversationId={conversation.id} 
                  dialogue={conversation.dialogues[currentSlideIndex]} 
                  onUpdateDialogue={handleUpdateDialogueField} 
                />
              </div>
              
              {conversation.dialogues[currentSlideIndex].explanation && (
                <div className="mt-12 max-w-2xl mx-auto w-full">
                  <div className="p-6 bg-theme-accent/[0.04] border border-theme-accent/20 rounded-xl relative text-left">
                    <div className="absolute top-0 right-0 p-4 opacity-10">
                      <Lightbulb className="w-16 h-16 text-theme-accent" />
                    </div>
                    <div className="flex items-center gap-2 mb-3 relative z-10">
                      <Lightbulb className="w-5 h-5 text-theme-accent" />
                      <h4 className="text-sm font-bold uppercase tracking-widest text-theme-accent">
                        Góc học tập
                      </h4>
                    </div>
                    <div className="relative z-10 text-base md:text-lg text-theme-primary/80 leading-relaxed font-serif markdown-body whitespace-pre-wrap">
                      <Markdown>{conversation.dialogues[currentSlideIndex].explanation}</Markdown>
                    </div>
                  </div>
                </div>
              )}

              <div className="absolute left-1.5 sm:-left-5 top-1/2 -translate-y-1/2 z-10">
                <button
                  onClick={() => setCurrentSlideIndex(Math.max(0, currentSlideIndex - 1))}
                  disabled={currentSlideIndex === 0}
                  className="p-2 sm:p-3 bg-theme-panel border border-theme-subtle rounded-full text-theme-primary shadow-lg hover:text-theme-accent hover:border-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] disabled:opacity-30 disabled:hover:text-theme-primary disabled:hover:border-theme-subtle cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>
              </div>
              <div className="absolute right-1.5 sm:-right-5 top-1/2 -translate-y-1/2 z-10">
                <button
                  onClick={() => setCurrentSlideIndex(Math.min(conversation.dialogues.length - 1, currentSlideIndex + 1))}
                  disabled={currentSlideIndex === conversation.dialogues.length - 1}
                  className="p-2 sm:p-3 bg-theme-panel border border-theme-subtle rounded-full text-theme-primary shadow-lg hover:text-theme-accent hover:border-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] disabled:opacity-30 disabled:hover:text-theme-primary disabled:hover:border-theme-subtle cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>
              </div>
            </div>
          ) : (
            <div className="text-center text-theme-primary/50 py-12 border border-theme-subtle border-dashed bg-theme-panel">
              Chưa có câu thoại nào. Hãy thêm câu mới!
            </div>
          )}
        </div>
      )}

      {isAdding && (
        <div className="fixed inset-0 bg-theme-base/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAddDialogue}
            className="bg-theme-panel p-6 border border-theme-subtle space-y-4 w-full max-w-lg shadow-2xl"
          >
            <h4 className="text-theme-accent uppercase tracking-wider text-xs font-medium mb-4">
              Thêm câu hội thoại
            </h4>
            {duplicateWarningId && (
              <div className="bg-red-500/10 border border-red-500/30 text-red-500 p-4 rounded-lg flex items-start gap-3 mb-4">
                <Info className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-sm mb-1">Câu thoại này đã tồn tại!</p>
                  <button
                    type="button"
                    onClick={() => {
                      const el = document.getElementById(`dialogue-${duplicateWarningId}`);
                      if (el) {
                        el.scrollIntoView({ behavior: "smooth", block: "center" });
                        setHighlightedExampleId(duplicateWarningId);
                        setTimeout(() => setHighlightedExampleId(null), 3000);
                      }
                    }}
                    className="text-xs underline text-red-700 dark:text-red-300 hover:text-red-900 dark:hover:text-red-200 transition-colors cursor-pointer"
                  >
                    Nhấn vào đây để xem câu hiện có
                  </button>
                </div>
              </div>
            )}
            <div className="space-y-2">
              <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">
                Tiếng Nhật *
              </label>
              <input
                required
                type="text"
                value={newJp}
                onChange={(e) => setNewJp(e.target.value)}
                className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">
                Phiên âm Hiragana
              </label>
              <input
                type="text"
                value={newHira}
                onChange={(e) => setNewHira(e.target.value)}
                className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">
                Phiên âm Romaji
              </label>
              <input
                type="text"
                value={newRomaji}
                onChange={(e) => setNewRomaji(e.target.value)}
                className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">
                Nghĩa tiếng Việt
              </label>
              <input
                type="text"
                value={newVietnamese}
                onChange={(e) => setNewVietnamese(e.target.value)}
                className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] uppercase tracking-wider text-theme-primary/60 font-medium">
                Giải thích chi tiết
              </label>
              <textarea
                value={newExplanation}
                onChange={(e) => setNewExplanation(e.target.value)}
                className="w-full bg-theme-base border border-theme-subtle px-4 py-2 text-theme-primary placeholder-theme-primary/40 focus:outline-none focus:border-theme-accent transition-colors h-24 resize-none"
                placeholder="Giải thích chi tiết ngữ pháp, từ vựng..."
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                type="submit"
                disabled={!String(newJp || "").trim()}
                className="bg-theme-accent hover:bg-theme-accent-hover disabled:bg-theme-active disabled:text-theme-primary/40 text-theme-inverted font-bold py-2 px-6 uppercase tracking-widest text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex-1"
              >
                Thêm
              </button>
              <button
                type="button"
                onClick={() => setIsAdding(false)}
                className="text-theme-primary/60 hover:text-theme-primary px-4 py-2 uppercase tracking-wider text-xs transition-colors flex-1 border border-theme-subtle hover:border-theme-primary/30"
              >
                Hủy
              </button>
            </div>
          </form>
        </div>
      )}


      {/* Modal for Converting to Topic */}
      {confirmingConvert && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setConfirmingConvert(false)} />
          <div className="bg-theme-panel border border-theme-subtle rounded-xl shadow-2xl p-6 w-full max-w-md relative z-10 flex flex-col">
            <h3 className="text-xl font-serif text-theme-primary mb-4">Chuyển thành Chuyên đề</h3>
            <p className="text-theme-primary/70 mb-6">Bạn có muốn chuyển hội thoại này thành một Chuyên đề học sâu và xóa khỏi đây không?</p>
            <div className="flex gap-3 justify-end mt-2">
              <button onClick={() => setConfirmingConvert(false)} className="px-4 py-2 text-theme-primary/60 hover:text-theme-primary text-sm uppercase tracking-wider">Hủy</button>
              <button 
                onClick={() => {
                  if (!onAddIntensiveWord) return;
                  const newWord = {
                    id: String(Date.now()) + Math.random().toString(36).slice(2),
                    word: conversation.title,
                    reading: "",
                    category: "Khác",
                    explanation: conversation.description || "",
                    examples: conversation.dialogues.map(d => ({
                      id: d.id,
                      sentence: d.japanese,
                      reading: d.hiragana,
                      romaji: d.romaji,
                      translation: d.vietnamese,
                      specialNote: d.explanation || "",
                      hasAudio: d.hasAudio,
                      audioUrl: d.audioUrl
                    })),
                    createdAt: Date.now()
                  };
                  onAddIntensiveWord(newWord);
                  onRemoveConversation(conversation.id);
                  onBack();
                  setConfirmingConvert(false);
                }}
                className="bg-theme-accent text-theme-inverted px-6 py-2 rounded font-bold uppercase tracking-widest text-sm hover:opacity-90"
              >
                Đồng ý
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal for Moving Dialogue */}
      {movingDialogueId && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div 
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setMovingDialogueId(null)}
          />
          <div className="bg-theme-panel border border-theme-subtle rounded-xl shadow-2xl p-4 sm:p-6 w-full max-w-md relative z-10 flex flex-col max-h-[85dvh] pb-safe">
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-serif text-theme-primary">
                Chuyển sang chủ đề khác
              </h3>
              <button
                onClick={() => setMovingDialogueId(null)}
                className="p-2 text-theme-primary/40 hover:text-theme-primary transition-colors rounded-full hover:bg-theme-hover"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto custom-scrollbar -mx-2 px-2 flex flex-col gap-2">
              {conversations.filter(c => c.id !== conversation.id).map(targetConv => (
                <button
                  key={targetConv.id}
                  onClick={() => {
                    const dialogueToMove = conversation.dialogues.find(d => d.id === movingDialogueId);
                    if (dialogueToMove) {
                      handleMoveDialogue(dialogueToMove, targetConv.id);
                    }
                  }}
                  className="w-full text-left px-4 py-3 text-base text-theme-primary/80 hover:text-theme-accent hover:bg-theme-accent/10 rounded-lg border border-theme-subtle hover:border-theme-accent/30 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex items-center justify-between group"
                >
                  <span className="truncate pr-4 font-medium">{targetConv.title}</span>
                  <ArrowRight className="w-4 h-4 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity shrink-0" />
                </button>
              ))}
              
              {conversations.filter(c => c.id !== conversation.id).length === 0 && (
                <div className="text-center py-4 text-theme-primary/50 text-sm italic">
                  Không có hội thoại nào khác để chuyển tới
                </div>
              )}
              
              <hr className="border-theme-subtle my-2" />
              <button
                onClick={() => {
                  const d = conversation.dialogues.find(x => x.id === movingDialogueId);
                  if (d && onAddIntensiveWord) {
                    onAddIntensiveWord({
                      id: String(Date.now()) + Math.random().toString(36).slice(2),
                      word: d.japanese,
                      reading: d.hiragana || "",
                      category: "Khác",
                      explanation: d.explanation || "",
                      examples: [{
                        id: d.id,
                        sentence: d.japanese,
                        reading: d.hiragana,
                        romaji: d.romaji,
                        translation: d.vietnamese,
                        specialNote: d.explanation || "",
                        hasAudio: d.hasAudio,
                        audioUrl: d.audioUrl
                      }],
                      createdAt: Date.now()
                    });
                    onUpdate(conversation.id, {
                      dialogues: conversation.dialogues.filter(x => x.id !== movingDialogueId)
                    });
                    setMovingDialogueId(null);
                  }
                }}
                className="w-full text-left px-4 py-3 text-base text-theme-accent hover:bg-theme-accent/10 rounded-lg border border-theme-accent/30 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex items-center justify-between group"
              >
                <span className="truncate pr-4 font-medium italic">Tạo thành Chuyên đề mới</span>
                <Brain className="w-4 h-4 opacity-70 group-hover:opacity-100 transition-opacity" />
              </button>
            </div>
          </div>
        </div>
      )}

      {!isAdding && viewMode === "list" && (
        <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] md:bottom-8 z-20 w-full mt-4 flex justify-center pointer-events-none">
          <button
            onClick={() => setIsAdding(true)}
            className="flex items-center gap-2 text-theme-inverted bg-theme-accent hover:bg-theme-accent-light uppercase tracking-widest text-xs font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] py-3 px-6 sm:px-8 justify-center rounded-full shadow-[0_8px_30px_rgb(0,0,0,0.3)] pointer-events-auto hover:scale-105 min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            Thêm câu mới
          </button>
        </div>
      )}
    </div>
  );
}


function getVocabForConversation(conversation: Conversation, mainDeck: KanjiCard[]): KanjiCard[] {
  const combinedText = conversation.dialogues.map(d => d.japanese).join(" ");
  
  const asteriskWords = new Set<string>();
  const regex = /\*([^\*]+)\*/g;
  let match;
  while ((match = regex.exec(combinedText)) !== null) {
    asteriskWords.add(match[1]);
  }
  
  if (asteriskWords.size > 0) {
    const matchedCards = new Set<KanjiCard>();
    
    for (const aw of asteriskWords) {
      let bestCard: KanjiCard | null = null;
      let bestLength = 0;
      
      mainDeck.forEach(card => {
        const wordStr = card.kanji || card.reading;
        if (!wordStr || wordStr.length === 0) return;
        
        let matchLength = 0;
        
        if (aw.includes(wordStr)) {
          matchLength = wordStr.length;
        }
        if (card.kanji) {
          const stem = card.kanji.replace(/[ぁ-ん]+$/, '');
          if (stem && stem !== card.kanji && /[\u4e00-\u9faf々]/.test(stem) && aw.includes(stem)) {
            matchLength = Math.max(matchLength, stem.length);
          }
        }
        if (card.forms) {
          for (const form of card.forms) {
            if (form.value && aw.includes(form.value)) {
              matchLength = Math.max(matchLength, form.value.length);
            }
          }
        }
        
        if (matchLength > bestLength) {
          bestLength = matchLength;
          bestCard = card;
        }
      });
      
      if (bestCard) {
        matchedCards.add(bestCard);
      }
    }
    
    return Array.from(matchedCards);
  }
  
  const uniqueWords = new Map<string, KanjiCard>();
  mainDeck.forEach(card => {
    const wordStr = card.kanji || card.reading;
    if (!wordStr || wordStr.length === 0) return;
    
    let isMatch = combinedText.includes(wordStr);
    if (!isMatch && card.kanji) {
      const stem = card.kanji.replace(/[ぁ-ん]+$/, '');
      if (stem && stem !== card.kanji && /[\u4e00-\u9faf々]/.test(stem) && combinedText.includes(stem)) {
        isMatch = true;
      }
    }
    if (!isMatch && card.forms) {
      for (const form of card.forms) {
        if (form.value && combinedText.includes(form.value)) {
          isMatch = true;
          break;
        }
      }
    }

    if (isMatch) {
      if (!uniqueWords.has(wordStr)) {
        uniqueWords.set(wordStr, card);
      }
    }
  });

  return Array.from(uniqueWords.values());
}

function ConversationVocabReview({
  conversation,
  mainDeck,
  onUpdate,
  onRecordReview
}: {
  conversation: Conversation;
  mainDeck: KanjiCard[];
  onUpdate: (id: string, updates: Partial<Conversation>) => void;
  onRecordReview?: (isCorrect: boolean) => void;
}) {
  const [vocab, setVocab] = useState<KanjiCard[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);

  useEffect(() => {
    let extracted = getVocabForConversation(conversation, mainDeck);
    
    const scores = conversation.vocabScores || {};
    
    const shuffled = [...extracted];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    
    const sorted = shuffled.sort((a, b) => {
      const isRedA = a.interval <= 1 || a.repetition === 0;
      const isRedB = b.interval <= 1 || b.repetition === 0;
      
      const scoreA = scores[a.id] || 0;
      const scoreB = scores[b.id] || 0;
      
      const isUnrememberedA = isRedA || scoreA < 0 ? 1 : 0;
      const isUnrememberedB = isRedB || scoreB < 0 ? 1 : 0;
      
      return isUnrememberedB - isUnrememberedA;
    });
    
    setVocab(sorted);
    setCurrentIndex(0);
    setIsFlipped(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id]);

  const handleScore = (change: number) => {
    const currentCard = vocab[currentIndex];
    const scores = { ...(conversation.vocabScores || {}) };
    scores[currentCard.id] = (scores[currentCard.id] || 0) + change;
    onUpdate(conversation.id, { vocabScores: scores });

    if (onRecordReview) {
      onRecordReview(change > 0);
    }
    
    if (currentIndex < vocab.length - 1) {
      setCurrentIndex(currentIndex + 1);
      setIsFlipped(false);
    } else {
      setCurrentIndex(vocab.length);
    }
  };

  if (vocab.length === 0) {
    return (
      <div className="text-center text-theme-primary/50 py-12 border border-theme-subtle border-dashed bg-theme-panel">
        Không có từ vựng nào trong hội thoại này được tìm thấy.
      </div>
    );
  }

  if (currentIndex >= vocab.length) {
    return (
      <div className="text-center py-20 bg-theme-panel border border-theme-subtle shadow-sm rounded-xl">
        <h3 className="text-2xl font-serif text-theme-accent mb-4 tracking-wide">Hoàn thành phiên ôn tập!</h3>
        <button
          onClick={() => {
            let extracted = [...vocab];
            const scores = conversation.vocabScores || {};
            extracted = extracted.sort(() => Math.random() - 0.5);
            extracted = extracted.sort((a, b) => {
              const scoreA = scores[a.id] || 0;
              const scoreB = scores[b.id] || 0;
              return scoreA - scoreB;
            });
            setVocab(extracted);
            setCurrentIndex(0);
            setIsFlipped(false);
          }}
          className="bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold py-3 px-8 uppercase tracking-widest text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] rounded shadow-md hover:shadow-lg"
        >
          Học lại
        </button>
      </div>
    );
  }

  const currentCard = vocab[currentIndex];

  return (
    <div className="max-w-2xl mx-auto w-full flex flex-col items-center pb-12 mt-6">
      <div className="text-theme-primary/40 text-[11px] uppercase tracking-[0.2em] font-medium mb-6">
        Từ vựng {currentIndex + 1} / {vocab.length}
      </div>
      
      <div 
        className={`w-full min-h-[260px] sm:aspect-[16/9] mb-6 sm:mb-10 ${!isFlipped ? 'cursor-pointer' : ''}`}
        style={{ perspective: "1000px" }}
        onClick={() => {
          if (!isFlipped) setIsFlipped(true);
        }}
      >
        <motion.div
          className="w-full h-full relative"
          style={{ transformStyle: "preserve-3d" }}
          animate={{ rotateY: isFlipped ? 180 : 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 20 }}
        >
          {/* Front */}
          <div 
            className="absolute inset-0 bg-theme-panel border border-theme-subtle flex flex-col items-center justify-center p-5 sm:p-8 shadow-2xl rounded-2xl group"
            style={{ backfaceVisibility: "hidden" }}
          >
            <div className="flex items-center justify-center gap-3 sm:gap-4 max-w-full flex-wrap">
              <h2 className="text-4xl sm:text-6xl md:text-8xl font-serif text-theme-primary text-center leading-tight break-words max-w-full">
                {currentCard.kanji || currentCard.reading}
              </h2>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  playAudio(e, currentCard.kanji || currentCard.reading, currentCard.audioUrl);
                }}
                className="p-3 text-theme-primary/50 hover:text-theme-accent hover:bg-theme-hover rounded-full transition-colors opacity-100 sm:opacity-0 sm:group-hover:opacity-100 cursor-pointer shrink-0"
                title="Nghe phát âm"
              >
                <Volume2 className="w-6 h-6 sm:w-8 sm:h-8" />
              </button>
            </div>
          </div>

          {/* Back */}
          <div 
            className="absolute inset-0 bg-theme-panel border-2 border-theme-accent flex flex-col items-center justify-center p-5 sm:p-10 shadow-2xl rounded-2xl text-center group overflow-y-auto"
            style={{ backfaceVisibility: "hidden", transform: "rotateY(180deg)" }}
          >
             <div className="flex items-center justify-center gap-2 sm:gap-3 mb-4 sm:mb-6 flex-wrap max-w-full">
               <div className="text-2xl sm:text-4xl md:text-5xl font-serif text-theme-accent break-words max-w-full">
                  {currentCard.reading}
               </div>
               <button
                 onClick={(e) => {
                   e.stopPropagation();
                   playTTS(currentCard.reading || currentCard.kanji!);
                 }}
                 className="p-2 text-theme-primary/50 hover:text-theme-accent hover:bg-theme-hover rounded-full transition-colors opacity-100 sm:opacity-0 sm:group-hover:opacity-100 cursor-pointer shrink-0"
                 title="Nghe phát âm"
               >
                 <Volume2 className="w-5 h-5 sm:w-6 sm:h-6" />
               </button>
             </div>
             {currentCard.sinoVietnamese && (
                <div className="text-base sm:text-lg md:text-xl text-theme-accent/80 font-serif mb-2 uppercase tracking-widest break-words max-w-full">
                  {currentCard.sinoVietnamese}
                </div>
             )}
             {currentCard.romaji && (
                <div className="text-base sm:text-xl md:text-2xl text-theme-primary/50 font-mono mb-4 sm:mb-6 tracking-[0.15em] sm:tracking-[0.2em] uppercase break-words max-w-full">
                  {currentCard.romaji}
                </div>
             )}
             <div className="text-xl sm:text-2xl md:text-3xl text-theme-primary/90 font-medium mt-1 break-words max-w-full">
                {currentCard.meaning}
             </div>
          </div>
        </motion.div>
      </div>

      <div className="min-h-16 w-full max-w-sm">
        <AnimatePresence mode="wait">
          {isFlipped ? (
            <motion.div 
              key="buttons"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="flex gap-4 w-full h-14"
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleScore(-1);
                }}
                className="flex-1 bg-red-500/10 hover:bg-red-500/20 text-red-500 border border-red-500/30 font-bold py-3 px-6 uppercase tracking-widest text-sm transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] rounded-xl hover:scale-105 active:scale-95 shadow-sm"
              >
                Quên
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleScore(1);
                }}
                className="flex-1 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold py-3 px-6 uppercase tracking-widest text-sm transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] rounded-xl hover:scale-105 active:scale-95 shadow-md"
              >
                Nhớ
              </button>
            </motion.div>
          ) : (
             <motion.div 
               key="hint"
               initial={{ opacity: 0 }}
               animate={{ opacity: 1 }}
               exit={{ opacity: 0 }}
               className="text-theme-primary/40 text-xs uppercase tracking-widest text-center h-full flex items-center justify-center font-medium"
             >
               Chạm vào thẻ để lật
             </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}


function SentenceAudio({ conversationId, dialogue, onUpdateDialogue }: { conversationId: string, dialogue: DialogueSentence, onUpdateDialogue: (id: string, updates: Partial<DialogueSentence>) => void }) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioInputRef = React.useRef<HTMLInputElement>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const handleGenerateAI = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const textToRead = dialogue.japanese || dialogue.hiragana;
    if (!textToRead) return;
    setIsGenerating(true);
    try {
      const url = await generateAndUploadTTS(textToRead);
      if (url) {
        onUpdateDialogue(dialogue.id, { hasAudio: true, audioUrl: url });
        setAudioUrl(url);
        playAudioUrl(url);
      } else {
        notify.error("Có lỗi khi tạo âm thanh.");
      }
    } catch(err) {
      notify.error("Lỗi khi gọi AI tạo âm thanh");
    } finally {
      setIsGenerating(false);
    }
  };

  useEffect(() => {
    let active = true;
    if (dialogue.audioUrl) {
      if (dialogue.audioUrl.startsWith('firestore:') && auth.currentUser) {
        const audioId = dialogue.audioUrl.split(':')[1];
        getDoc(doc(db, 'global_audio', audioId)).then((docSnap) => {
           if (docSnap.exists() && active) {
              setAudioUrl(docSnap.data().data);
           }
        }).catch(err => console.error("Failed to load audio from firestore", err));
      } else {
        setAudioUrl(dialogue.audioUrl);
      }
    } else if (dialogue.hasAudio) {
      localforage.getItem<Blob>(`audio_${conversationId}_${dialogue.id}`).then((blob) => {
        if (blob && active) {
          setAudioUrl(URL.createObjectURL(blob));
        }
      });
    }
    return () => {
      active = false;
    };
  }, [conversationId, dialogue.id, dialogue.hasAudio, dialogue.audioUrl]);

  const [isUploading, setIsUploading] = useState(false);
  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setIsUploading(true);
      try {
        let uploadedToStorage = false;
        if (auth.currentUser) {
          try {
            const base64 = await fileToBase64(file);
            const audioId = `${conversationId}_${dialogue.id}`;
            const audioDocRef = doc(db, 'global_audio', audioId);
            await setDoc(audioDocRef, { data: base64, createdAt: Date.now() });
            onUpdateDialogue(dialogue.id, { hasAudio: true, audioUrl: 'firestore:' + audioId });
            setAudioUrl(base64);
            uploadedToStorage = true;
          } catch (storageErr) {
            console.warn("Firestore audio upload failed, falling back to local", storageErr);
          }
        }
        
        if (!uploadedToStorage) {
          await localforage.setItem(`audio_${conversationId}_${dialogue.id}`, file);
          const url = URL.createObjectURL(file);
          onUpdateDialogue(dialogue.id, { hasAudio: true, audioUrl: null });
          setAudioUrl(url);
        }
      } catch (err) {
        console.error("Upload error", err);
      }
      setIsUploading(false);
    }
    if (e.target) {
        e.target.value = '';
    }
  };
  
  const handleRemoveAudio = async () => {
    if (auth.currentUser && dialogue.audioUrl) {
      try {
        if (dialogue.audioUrl.startsWith('firestore:')) {
           const audioId = dialogue.audioUrl.split(':')[1];
           await deleteDoc(doc(db, 'global_audio', audioId));
        } else {
           const storageRef = ref(storage, `users/${auth.currentUser.uid}/conversations/${conversationId}/audio_${dialogue.id}.mp3`);
           await deleteObject(storageRef);
        }
      } catch (e) {
        console.error("Delete error", e);
      }
    } else {
      await localforage.removeItem(`audio_${conversationId}_${dialogue.id}`);
    }
    if (audioUrl && !audioUrl.startsWith('http')) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    onUpdateDialogue(dialogue.id, { hasAudio: false, audioUrl: null }); 
  };

  return (
    <div className="mt-2 flex items-center gap-2">
      <input 
        type="file" 
        accept="audio/*,.mp3,.wav,.m4a" 
        ref={audioInputRef} 
        onChange={handleUploadAudio} 
        className="sr-only" 
      />
      {!audioUrl ? (
        <div className="flex flex-wrap items-center gap-2">
          <button 
            onClick={(e) => { e.stopPropagation(); audioInputRef.current?.click(); }} 
            className="flex items-center gap-1.5 px-2 py-1 bg-theme-primary/10 text-theme-primary/70 rounded text-[10px] hover:bg-theme-accent hover:text-theme-inverted transition-colors"
          >
            <Volume2 className="w-3 h-3" />
            {isUploading ? 'Đang tải...' : 'Thêm MP3'}
          </button>
          <button 
            onClick={handleGenerateAI}
            disabled={isGenerating}
            className="flex items-center gap-1.5 px-2 py-1 bg-theme-accent/10 text-theme-accent rounded text-[10px] hover:bg-theme-accent hover:text-theme-inverted transition-colors disabled:opacity-50"
          >
            <Music className="w-3 h-3" />
            {isGenerating ? 'Đang tạo...' : 'Tải âm thanh (AI)'}
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2 w-full max-w-sm">
          <audio controls src={audioUrl} className="h-8 flex-1" />
          <button 
            onClick={(e) => { e.stopPropagation(); handleRemoveAudio(); }}
            className="p-1.5 text-red-500/70 hover:text-red-500 hover:bg-red-500/10 rounded transition-colors"
            title="Xóa MP3"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
