function toFen(value) {
  return BigInt(String(value == null ? 0 : value));
}

function memberDiscountFen(grossFen, discountRateBp) {
  const gross = toFen(grossFen);
  const rate = Number(discountRateBp);
  if (!Number.isInteger(rate) || rate >= 10000) {
    return null;
  }
  return Number((gross * BigInt(10000 - rate)) / 10000n);
}

function chooseDiscount({ grossFen, member, rules }) {
  const gross = Number(grossFen) || 0;
  let candidateA = null;
  if (member && Number(member.discount_rate_bp) < 10000) {
    const amount = memberDiscountFen(gross, member.discount_rate_bp);
    if (amount != null) {
      candidateA = { type: 'MEMBER', fen: amount };
    }
  }

  let candidateB = null;
  const active = (rules || []).filter((rule) => (
    (!rule.status || rule.status === 'ACTIVE')
    && Number(rule.threshold_fen) <= gross
  ));
  if (active.length) {
    active.sort((a, b) => {
      const byThreshold = Number(b.threshold_fen) - Number(a.threshold_fen);
      if (byThreshold !== 0) return byThreshold;
      return Number(b.reduce_fen) - Number(a.reduce_fen);
    });
    candidateB = { type: 'FULL_REDUCTION', fen: Number(active[0].reduce_fen), rule_id: active[0].id };
  }

  let chosen = { discount_type: 'NONE', discount_fen: 0 };
  if (candidateA && !candidateB) {
    chosen = { discount_type: 'MEMBER', discount_fen: candidateA.fen };
  } else if (!candidateA && candidateB) {
    chosen = { discount_type: 'FULL_REDUCTION', discount_fen: candidateB.fen };
  } else if (candidateA && candidateB) {
    if (candidateA.fen > candidateB.fen) {
      chosen = { discount_type: 'MEMBER', discount_fen: candidateA.fen };
    } else if (candidateA.fen < candidateB.fen) {
      chosen = { discount_type: 'FULL_REDUCTION', discount_fen: candidateB.fen };
    } else {
      chosen = { discount_type: 'MEMBER', discount_fen: candidateA.fen };
    }
  }

  return {
    ...chosen,
    candidate_a_fen: candidateA ? candidateA.fen : null,
    candidate_b_fen: candidateB ? candidateB.fen : null
  };
}

module.exports = {
  chooseDiscount,
  memberDiscountFen
};
