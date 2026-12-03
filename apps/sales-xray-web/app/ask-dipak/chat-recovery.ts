import type { ChatState, Conversation, Language } from "./chat-state";

export function recoveryCopy(language: Language, text = "") {
  const chosen =
    language === "auto" && /[\u0900-\u097f]/.test(text) ? "hi" : language;
  if (chosen === "hi")
    return {
      lost: "कनेक्शन टूट गया, फिर कोशिश करने के लिए टैप करें",
      retry: "फिर कोशिश करें",
      waiting: "आपका जवाब तैयार हो रहा है। कृपया थोड़ा रुकें।",
      deleted: "यह बातचीत हटा दी गई है। आपका ड्राफ़्ट सुरक्षित है।",
    };
  if (chosen === "mr")
    return {
      lost: "कनेक्शन तुटले, पुन्हा प्रयत्न करण्यासाठी टॅप करा",
      retry: "पुन्हा प्रयत्न करा",
      waiting: "तुमचे उत्तर तयार होत आहे. कृपया थोडे थांबा.",
      deleted: "हे संभाषण हटवले आहे. तुमचा मसुदा सुरक्षित आहे.",
    };
  return {
    lost: "Connection lost, tap to retry",
    retry: "Retry message",
    waiting: "Your answer is being prepared. Please wait a moment.",
    deleted: "This conversation was deleted. Your draft is kept.",
  };
}

/** Only the accepted request's assistant turn may clear the saved retry/draft. */
export function reconciledState(
  current: ChatState,
  body: Conversation,
): ChatState {
  const pending = current.pending;
  const index =
    pending?.thread === body.id
      ? body.messages.findIndex((message) => message.request_id === pending.id)
      : -1;
  const completed =
    !body.pending &&
    index >= 0 &&
    body.messages[index + 1]?.role === "assistant";
  return {
    ...current,
    active: body.id,
    pending: pending?.thread === body.id ? pending : undefined,
    ...(body.pending && index >= 0 && pending
      ? { pending: { ...pending, accepted: true } }
      : {}),
    ...(completed
      ? {
          pending: undefined,
          draft: current.draft.trim() === pending?.text ? "" : current.draft,
        }
      : {}),
  };
}
