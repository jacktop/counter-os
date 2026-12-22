function computeRounding(baseFen) {
  const base = Number(baseFen) || 0;
  const roundingFen = base % 100;
  return {
    rounding_fen: roundingFen,
    receivable_fen: base - roundingFen
  };
}

function receivableWithoutRounding(grossFen, discountFen) {
  return Number(grossFen) - Number(discountFen);
}

module.exports = {
  computeRounding,
  receivableWithoutRounding
};
