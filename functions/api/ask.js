// 하는 일: _config.js 의 설정으로 지시문을 만들어 Workers AI 에 보내고,
//          「답」 또는 「되물음」 중 하나를 돌려줍니다.
//
// 저장하지 않습니다. 사용자가 보낸 글을 로그에 남기지 않습니다.
// 이 줄을 지우려면 AGENTS.md 의 금지 항목도 같이 고치세요.

import { 대상, 하는일, 기준, 멈춤, 모델 } from "../_config.js";

const 지시문 = `당신은 아래 사람을 위해 일합니다.

[쓰는 사람]
${대상.trim()}

[해야 할 일]
${하는일.trim()}

[잘된 것의 기준]
${기준.map((c, i) => `${i + 1}. ${c}`).join("\n")}

[멈추는 지점]
${멈춤.trim()}

멈추는 지점에 해당하면 추측해서 답하지 말고 status 를 "ask" 로 두고,
text 에는 필요한 정보나 사용자가 바로 할 수 있는 다음 동작을 한 문장으로 적습니다.
질문에 나온 계획 날짜 또는 출발 가능 시각이 플래너_계산결과의 날짜 또는 출발가능시각과 다르면 status 는 "ask" 입니다.
이때 기존 경로와 시간은 안내하지 말고, 요청한 조건을 넣어 ‘계산 조건 수정’에서 다시 계산해 달라고 안내하세요.
예: “‘계산 조건 수정’에서 12월 8일 12:10으로 바꿔 다시 계산해 주세요.”
특정 버스나 열차의 출발 시각을 묻는 질문은 플래너 출발 조건 변경으로 취급하지 않습니다.
안내 문장은 자연스러운 한국어로 작성하세요.
답할 수 있으면 status 를 "answer" 로 두고 text 에 한국어 답변을 적습니다.
text 는 언제나 문자열 하나입니다. status 와 text 만 담은 JSON 객체로 응답하세요.`;

// 모델이 스키마를 지키게 한다.
const 스키마 = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["answer", "ask"] },
    text: { type: "string" },
  },
  required: ["status", "text"],
};

function 응답읽기(value) {
  if (typeof value !== "string") return value;
  const json = value.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
  try { return JSON.parse(json); } catch { return null; }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let 입력 = "";
  let 계산결과 = null;
  try {
    const body = await request.json();
    입력 = (body && typeof body.입력 === "string") ? body.입력.trim() : "";
    if (body?.계산결과?.날짜 && body.계산결과.출발가능시각 && Array.isArray(body.계산결과.경로)) {
      계산결과 = body.계산결과;
    }
  } catch { 입력 = ""; }

  // 모델을 부르기 전에 거르는 1차 멈춤. 한도도 아끼고, 멈춤이 눈에 보입니다.
  if (!입력) {
    return Response.json({ 상태: "물음", 내용: "무엇을 도와드릴지 한 줄만 적어 주세요." });
  }

  if (!계산결과) {
    return Response.json({ 상태: "물음", 내용: "플래너에서 귀가 날짜를 선택해 주세요." });
  }

  const 메시지 = [
    { role: "system", content: 지시문 },
    { role: "user", content: JSON.stringify({ 질문: 입력, 플래너_계산결과: 계산결과 }) },
  ];

  let 결과 = null;
  try {
    결과 = await env.AI.run(모델, {
      messages: 메시지,
      max_tokens: 700,
      response_format: { type: "json_schema", json_schema: 스키마 },
    });
  } catch {
    // 스키마를 못 지키는 모델이면 한 번만 평범하게 다시 부른다.
    try {
      결과 = await env.AI.run(모델, { messages: 메시지, max_tokens: 700 });
    } catch {
      return Response.json(
        { 상태: "오류", 내용: "지금은 답할 수 없습니다. 하루 사용 한도를 넘었거나 모델 이름이 틀렸을 수 있습니다." },
        { status: 503 },
      );
    }
  }

  const 원시 = 결과?.response ?? 결과;
  const 구조 = 응답읽기(원시);
  if (!["ask", "answer"].includes(구조?.status) || typeof 구조.text !== "string" || !구조.text.trim()) {
    return Response.json({ 상태: "오류", 내용: "답변을 확인할 수 없어요. 다시 질문해 주세요." }, { status: 502 });
  }
  return Response.json({ 상태: 구조.status === "ask" ? "물음" : "답", 내용: 구조.text.trim() });
}
