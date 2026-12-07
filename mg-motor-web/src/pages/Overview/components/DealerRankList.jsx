/**
 * DealerRankList.jsx
 * -----------------------------------------------------------------------
 * Ranked list of dealers by lead volume.
 */

/**
 * DealerRankList — ranked leaderboard rows with an inline progress bar
 * per dealer, scaled against the top performer. Reads better than a
 * bare bar chart once dealer names get long, and the rank badge gives
 * the "who's winning" read at a glance.
 */
function DealerRankList({ dealers }) {
  const max = Math.max(1, ...dealers.map((d) => d.value));
  const medalTone = ["gold", "silver", "bronze"];

  return (
    <ul className="rank-list">
      {dealers.map((d, i) => {
        const pct = Math.round((d.value / max) * 100);
        return (
          <li className="rank-list__row" key={d.label}>
            <span className={`rank-list__badge${i < 3 ? ` rank-list__badge--${medalTone[i]}` : ""}`}>
              {i + 1}
            </span>
            <div className="rank-list__body">
              <div className="rank-list__top">
                <span className="rank-list__name">{d.label}</span>
                <span className="rank-list__value">{d.value.toLocaleString()} leads</span>
              </div>
              <div className="rank-list__track">
                <div className="rank-list__fill" style={{ width: `${pct}%` }} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export {
  DealerRankList,
};
