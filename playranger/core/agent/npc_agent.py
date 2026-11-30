"""B 组件：NPC 与玩法 Agent。

闭环：角色设定 + 记忆 + 当前状态 → 决策 → 规则校验 → 执行 → 观察状态变化
→ 带着新状态与记忆重新决策。

规则校验有三层：
1. persona 层：角色自身的约束（例如「不使用调试参数」）；
2. game_rules 层：动作类型必须在游戏当前允许的动作内，click 目标必须是当前可交互元素；
3. semantics 层：复用 ActionValidator 的白名单 / 前置条件 / 参数校验。

被拒绝的动作不会执行，Agent 会记录拒绝原因并重新决策。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from playranger.core.agent.contracts import (
    ActionVerdict,
    GameSession,
    Observation,
    RuleGate,
    SessionAction,
    state_diff,
)


# ── 角色设定 ───────────────────────────────────────────────


@dataclass
class NpcPersona:
    """NPC 的角色设定。"""

    name: str
    role: str
    goals: list[str] = field(default_factory=list)
    traits: list[str] = field(default_factory=list)
    constraints: list[str] = field(default_factory=list)
    forbidden_actions: list[str] = field(default_factory=list)
    goal_scene: str = "win"

    def to_prompt(self) -> str:
        return (
            f"角色名：{self.name}\n"
            f"身份：{self.role}\n"
            f"目标：{'；'.join(self.goals) or '在当前场景中做出合理行动'}\n"
            f"性格：{'；'.join(self.traits) or '谨慎'}\n"
            f"约束：{'；'.join(self.constraints) or '无'}\n"
            f"禁止动作：{self.forbidden_actions or '无'}"
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "role": self.role,
            "goals": list(self.goals),
            "traits": list(self.traits),
            "constraints": list(self.constraints),
            "forbidden_actions": list(self.forbidden_actions),
            "goal_scene": self.goal_scene,
        }

    def goal_reached(self, state: dict[str, Any]) -> bool:
        if state.get("victory") is True:
            return True
        return bool(self.goal_scene) and state.get("scene") == self.goal_scene


# ── 记忆 ───────────────────────────────────────────────────


class NpcMemory:
    """短期情节记忆：只保留最近 N 条行动-反馈，避免 prompt 膨胀。"""

    def __init__(self, max_entries: int = 20) -> None:
        self.max_entries = max(1, int(max_entries))
        self._entries: list[dict[str, Any]] = []

    def add(self, entry: dict[str, Any]) -> None:
        self._entries.append(dict(entry))
        if len(self._entries) > self.max_entries:
            self._entries = self._entries[-self.max_entries:]

    def recent(self, n: int = 5) -> list[dict[str, Any]]:
        return [dict(e) for e in self._entries[-n:]]

    def get(self, key: str, default: Any = None) -> Any:
        for entry in reversed(self._entries):
            if key in entry:
                return entry[key]
        return default

    def summary(self, n: int = 5) -> str:
        lines = []
        for entry in self.recent(n):
            changed = entry.get("changed") or {}
            delta = ", ".join(f"{k}:{v['from']}->{v['to']}" for k, v in changed.items())
            lines.append(
                f"- 第{entry.get('step')}步 {entry.get('action')} "
                f"结果={'ok' if entry.get('ok') else 'fail'} "
                f"变化=[{delta or '无'}] {entry.get('note') or ''}"
            )
        return "\n".join(lines) if lines else "（无历史）"

    def snapshot(self) -> list[dict[str, Any]]:
        return [dict(e) for e in self._entries]


# ── 决策 ───────────────────────────────────────────────────


@dataclass
class NpcDecision:
    action: SessionAction
    reason: str = ""
    source: str = "rule"
    confidence: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "action": self.action.to_dict(),
            "reason": self.reason,
            "source": self.source,
            "confidence": self.confidence,
        }


class NpcPolicy(Protocol):
    def decide(
        self, obs: Observation, persona: NpcPersona, memory: NpcMemory
    ) -> NpcDecision:
        ...

    def revise(
        self,
        obs: Observation,
        persona: NpcPersona,
        memory: NpcMemory,
        denied: ActionVerdict,
    ) -> NpcDecision | None:
        ...


class RuleNpcPolicy:
    """确定性规则策略：LLM 不可用时的兜底，也用于 CI 与离线演示。"""

    def decide(
        self, obs: Observation, persona: NpcPersona, memory: NpcMemory
    ) -> NpcDecision:
        candidates = self._candidates(obs, persona)
        if not candidates:
            return NpcDecision(SessionAction("wait", params={"ms": 100}, reason="无可用动作"),
                               reason="当前场景没有可交互元素", source="rule")
        return candidates[0]

    def revise(
        self,
        obs: Observation,
        persona: NpcPersona,
        memory: NpcMemory,
        denied: ActionVerdict,
    ) -> NpcDecision | None:
        denied_keys = {
            e.get("action_key")
            for e in memory.snapshot()
            if e.get("denied") and e.get("action_key")
        }
        for cand in self._candidates(obs, persona):
            if cand.action.key in denied_keys:
                continue
            label = cand.action.target or cand.action.action_type
            if label and label in denied.reason:
                continue
            return NpcDecision(
                cand.action,
                reason=f"上一个动作被拒绝（{denied.reason}），改为 {label}",
                source="rule_revise",
            )
        return None

    def _candidates(self, obs: Observation, persona: NpcPersona) -> list[NpcDecision]:
        out: list[NpcDecision] = []
        scene = obs.scene
        labels = [
            (item.get("text") or "").strip()
            for item in obs.interactables
            if item.get("text") or item.get("id")
        ]
        goal_text = "；".join(persona.goals)

        # 1. 目标词优先：例如目标含「通关」就先找「通关」按钮；
        #    当前场景没有这个按钮时也照样提议，交给规则闸门判定并触发重决策。
        for keyword in ("通关", "胜利", "开始", "继续"):
            if keyword in goal_text:
                hit = self._pick(obs, labels, keyword)
                if hit:
                    out.append(NpcDecision(
                        SessionAction("click", target=hit, reason=f"目标含「{keyword}」"),
                        reason=f"目标「{keyword}」对应按钮 {hit}", source="rule_goal",
                    ))
                else:
                    out.append(NpcDecision(
                        SessionAction("click", target=keyword,
                                      reason=f"目标含「{keyword}」，先尝试该目标"),
                        reason=f"目标词「{keyword}」当前不可见，交规则闸门判定",
                        source="rule_goal",
                    ))

        # 2. 场景推进：关卡内优先「下一关 / 通关」
        scene_priority = {
            "level1": ("下一关", "开始"),
            "level2": ("通关", "下一关"),
            "level3": ("通关",),
        }.get(scene, ())
        for keyword in scene_priority:
            hit = self._pick(obs, labels, keyword)
            if hit:
                out.append(NpcDecision(
                    SessionAction("click", target=hit, reason=f"场景 {scene} 的推进动作"),
                    reason=f"场景 {scene} 下推进剧情的按钮是 {hit}", source="rule_scene",
                ))

        # 3. 低血量：先自保
        hp = obs.state.get("hp")
        if isinstance(hp, (int, float)) and hp <= 30:
            for keyword in ("重新开始", "重启", "恢复"):
                hit = self._pick(obs, labels, keyword)
                if hit:
                    out.append(NpcDecision(
                        SessionAction("click", target=hit, reason=f"HP={hp}，优先自保"),
                        reason="血量过低，先重置关卡", source="rule_survival",
                    ))

        # 4. 兜底：第一个可交互元素
        for item in obs.interactables:
            selector = item.get("selector") or (f"#{item['id']}" if item.get("id") else None)
            if selector:
                out.append(NpcDecision(
                    SessionAction("click", target=selector, reason="兜底：点击第一个可交互元素"),
                    reason="没有匹配到目标词，先与场景交互", source="rule_fallback",
                ))
                break

        # 5. 等待
        out.append(NpcDecision(
            SessionAction("wait", params={"ms": 100}, reason="无可行动作，等待"),
            reason="当前无合法动作", source="rule_wait",
        ))
        return out

    @staticmethod
    def _pick(obs: Observation, labels: list[str], keyword: str) -> str | None:
        for label in labels:
            if keyword in label:
                selector = obs.find_target(label)
                if selector:
                    return selector
        return None


class LlmNpcPolicy:
    """LLM 策略：输出结构化动作；任何异常都降级到规则策略。"""

    def __init__(self, llm: Any, fallback: NpcPolicy | None = None,
                 max_tokens: int = 400) -> None:
        self.llm = llm
        self.fallback = fallback or RuleNpcPolicy()
        self.max_tokens = max_tokens
        self.last_source = "llm"

    def decide(
        self, obs: Observation, persona: NpcPersona, memory: NpcMemory
    ) -> NpcDecision:
        decision = self._ask(obs, persona, memory, denial=None)
        if decision is None:
            self.last_source = "rule_fallback"
            fallback = self.fallback.decide(obs, persona, memory)
            fallback.source = "rule"
            return fallback
        self.last_source = "llm"
        return decision

    def revise(
        self,
        obs: Observation,
        persona: NpcPersona,
        memory: NpcMemory,
        denied: ActionVerdict,
    ) -> NpcDecision | None:
        decision = self._ask(obs, persona, memory, denial=denied)
        if decision is None:
            self.last_source = "rule_fallback"
            fallback = self.fallback.revise(obs, persona, memory, denied)
            if fallback is not None:
                fallback.source = "rule"
            return fallback
        self.last_source = "llm_revise"
        return decision

    def _ask(
        self,
        obs: Observation,
        persona: NpcPersona,
        memory: NpcMemory,
        denial: ActionVerdict | None,
    ) -> NpcDecision | None:
        import json

        prompt = (
            "你在扮演游戏中的 NPC，请只输出 JSON。\n"
            f"{persona.to_prompt()}\n\n"
            f"当前场景：{obs.scene}\n"
            f"当前状态：{json.dumps(obs.state, ensure_ascii=False)}\n"
            f"可交互元素：{json.dumps(obs.interactables, ensure_ascii=False)}\n"
            f"允许的动作类型：{obs.available_actions}\n"
            f"最近记忆：\n{memory.summary()}\n"
        )
        if denial is not None:
            prompt += f"\n上一个动作被规则拒绝：{denial.reason}；请换一个合法动作。\n"
        prompt += (
            "\n输出格式："
            '{"action_type":"click","target":"#id 或按钮文本","params":{},'
            '"reason":"一句话","confidence":0.8}'
        )
        try:
            data = self.llm.chat_json(
                [
                    {"role": "system", "content": "你是游戏 NPC 决策器，只输出合法 JSON。"},
                    {"role": "user", "content": prompt},
                ],
                max_tokens=self.max_tokens,
            )
        except Exception:
            return None
        if not isinstance(data, dict) or not data.get("action_type"):
            return None
        action_type = str(data["action_type"])
        if action_type not in (obs.available_actions or []):
            return None
        target = data.get("target")
        resolved = obs.find_target(str(target)) if target else None
        raw_params = data.get("params")
        try:
            confidence = float(data.get("confidence") or 0.0)
        except (TypeError, ValueError):
            confidence = 0.0
        action = SessionAction(
            action_type=action_type,
            target=resolved or (str(target) if target else None),
            params=dict(raw_params) if isinstance(raw_params, dict) else {},
            reason=str(data.get("reason") or "LLM 决策"),
        )
        return NpcDecision(
            action=action,
            reason=str(data.get("reason") or "LLM 决策"),
            source="llm",
            confidence=confidence,
        )


# ── Agent ──────────────────────────────────────────────────


@dataclass
class NpcRunResult:
    persona: dict[str, Any]
    goal: str
    success: bool
    steps: list[dict[str, Any]] = field(default_factory=list)
    actions: list[dict[str, Any]] = field(default_factory=list)
    final_state: dict[str, Any] = field(default_factory=dict)
    memory: list[dict[str, Any]] = field(default_factory=list)
    blocked: list[dict[str, Any]] = field(default_factory=list)
    policy_sources: dict[str, int] = field(default_factory=dict)
    redecisions: int = 0
    illegal_blocked: int = 0
    game_rejected: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "persona": dict(self.persona),
            "goal": self.goal,
            "success": self.success,
            "steps": list(self.steps),
            "actions": list(self.actions),
            "final_state": dict(self.final_state),
            "memory": list(self.memory),
            "blocked": list(self.blocked),
            "policy_sources": dict(self.policy_sources),
            "redecisions": self.redecisions,
            "illegal_blocked": self.illegal_blocked,
            "game_rejected": self.game_rejected,
        }


class NpcAgent:
    """B 组件：角色设定 + 记忆 + 状态驱动的行动闭环。"""

    def __init__(
        self,
        session: GameSession,
        persona: NpcPersona,
        *,
        gate: RuleGate | None = None,
        policy: NpcPolicy | None = None,
        max_steps: int = 20,
        reset_on_start: bool = True,
        seed: int | None = None,
    ) -> None:
        self.session = session
        self.persona = persona
        self.gate = gate or RuleGate()
        self.policy = policy or RuleNpcPolicy()
        self.max_steps = max(1, int(max_steps))
        self.reset_on_start = reset_on_start
        self.seed = seed
        self.memory = NpcMemory()

    def run(self, goal: str | None = None) -> NpcRunResult:
        goal = goal or "；".join(self.persona.goals) or "推进游戏"
        if self.reset_on_start:
            self.session.reset(self.seed)

        obs = self.session.observe()
        steps: list[dict[str, Any]] = []
        actions: list[dict[str, Any]] = []
        blocked: list[dict[str, Any]] = []
        sources: dict[str, int] = {}
        redecisions = 0
        last_changed = False

        for step in range(1, self.max_steps + 1):
            if self.persona.goal_reached(obs.state):
                break

            decision = self.policy.decide(obs, self.persona, self.memory)
            verdict = self._check_persona(decision.action) or self.gate.check(
                decision.action, obs
            )
            basis = obs.state

            if not verdict.ok:
                blocked.append({
                    "step": step,
                    "action": decision.action.to_dict(),
                    "layer": verdict.layer,
                    "reason": verdict.reason,
                    "state_seen": dict(basis),
                })
                self.memory.add({
                    "step": step,
                    "action": decision.action.key,
                    "action_key": decision.action.key,
                    "ok": False,
                    "denied": True,
                    "note": f"规则拒绝({verdict.layer}): {verdict.reason}",
                })
                revised = self.policy.revise(obs, self.persona, self.memory, verdict)
                if revised is None:
                    break
                decision = revised
                verdict = self._check_persona(decision.action) or self.gate.check(
                    decision.action, obs
                )
                if not verdict.ok:
                    blocked.append({
                        "step": step,
                        "action": decision.action.to_dict(),
                        "layer": verdict.layer,
                        "reason": verdict.reason,
                        "state_seen": dict(basis),
                    })
                    break
                redecisions += 1

            sources[decision.source] = sources.get(decision.source, 0) + 1
            result = self.session.act(decision.action)
            obs_after = self.session.observe()
            changed = result.changed or state_diff(basis, obs_after.state)
            record = {
                "step": step,
                "decision": decision.to_dict(),
                "state_seen": dict(basis),
                "action": decision.action.to_dict(),
                "ok": result.ok,
                "error": result.error,
                "state_after": dict(obs_after.state),
                "changed": changed,
                "redecided_after_change": last_changed,
                "gate": "passed",
            }
            steps.append(record)
            actions.append(decision.action.to_dict())
            if result.rejected_by_game:
                record["rejected_by_game"] = True

            self.memory.add({
                "step": step,
                "scene": obs_after.scene,
                "action": decision.action.key,
                "action_key": decision.action.key,
                "ok": result.ok,
                "changed": changed,
                "note": result.error or "",
            })
            last_changed = bool(changed)
            obs = obs_after
            if not result.ok:
                break

        final = obs.state
        return NpcRunResult(
            persona=self.persona.to_dict(),
            goal=goal,
            success=self.persona.goal_reached(final),
            steps=steps,
            actions=actions,
            final_state=dict(final),
            memory=self.memory.snapshot(),
            blocked=blocked,
            policy_sources=sources,
            redecisions=redecisions,
            illegal_blocked=len(blocked),
            game_rejected=sum(1 for s in steps if s.get("rejected_by_game")),
        )

    def _check_persona(self, action: SessionAction) -> ActionVerdict | None:
        if action.action_type in self.persona.forbidden_actions:
            return ActionVerdict.deny(
                layer="persona",
                reason=f"动作 '{action.action_type}' 被角色约束禁止",
                suggestion="换用角色允许的动作",
            )
        return None
