import { useEffect, useRef, type ReactNode } from "react";
import {
  X,
  ArrowRight,
  RefreshCw,
  Check,
  Clock,
  PackageCheck,
  Truck,
  Undo2,
  FileText,
} from "lucide-react";
import { price, photo, date, label, type Row } from "./api";
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modal">
        <div className="line">
          <h2>{title}</h2>
          <button className="icon" onClick={close} aria-label="关闭">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export const Badge = ({ state }: { state: string }) => (
  <span className={"badge " + state}>{label[state] || state}</span>
);
export function Plan({ p, children }: { p: Row; children?: ReactNode }) {
  return (
    <section className={"plan " + p.status}>
      <div className="line">
        <strong>
          {p.action === "EXCHANGE" ? "换货" : "退货退款"}方案 · 第 {p.revision}{" "}
          版
        </strong>
        <Badge state={p.status} />
      </div>
      <div className="goods">
        <img src={photo(p.originalSku)} alt="" />
        <div>
          <b>
            {p.product} × {p.quantity}
          </b>
          <p>
            {p.original} 码{" "}
            {p.target && (
              <>
                <ArrowRight size={15} /> {p.target} 码
              </>
            )}
          </p>
        </div>
      </div>
      <dl>
        <dt>订单明细</dt>
        <dd>
          {p.orderId} / {p.lineId}
        </dd>
        <dt>{p.target ? "商品实付" : "预计退款"}</dt>
        <dd>{price(p.amountFen)}</dd>
        <dt>政策依据</dt>
        <dd>
          {p.clauseId} · v{p.policyVersion} · {p.effective} 生效
        </dd>
        <dt>{p.status === "WAIT_REVIEW" ? "复核截止" : "确认截止"}</dt>
        <dd>{date(p.expiresAt, true)}</dd>
      </dl>
      {p.reviewRequired && (
        <p className="note">
          <Clock size={15} /> 确认后需审核员复核，复核前不占库存。
        </p>
      )}
      {p.status === "INVALID" && (
        <p className="muted">
          {{
            OUT_OF_STOCK: "目标商品已售罄",
            INTENT_CHANGED: "需求已更新",
            EXPIRED: "已超过确认时限",
            RULE_CHANGED: "政策已更新",
          }[p.reason as string] || "当前方案不可用"}
        </p>
      )}
      {children}
    </section>
  );
}
export function Ticket({
  t,
  action,
  refresh,
  consult,
  busy,
}: {
  t: Row;
  action?: (op: string, body: Row) => void;
  refresh?: () => void;
  consult?: (id: string) => void;
  busy?: boolean;
}) {
  return (
    <section className="plan ticket">
      <div className="line">
        <strong>
          <PackageCheck size={18} /> {t.action === "RETURN" ? "退货" : "换货"}单{" "}
          {t.id}
        </strong>
        <div className="flex">
          <Badge state={t.state} />
          {refresh && (
            <button className="icon" title="刷新进度" onClick={refresh}>
              <RefreshCw size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="goods">
        <img src={photo(t.snapshot.originalSku)} alt="" />
        <div>
          <b>
            {t.snapshot.product} × {t.qty}
          </b>
          <p>
            {t.snapshot.original} 码{" "}
            {t.snapshot.target && "→ " + t.snapshot.target + " 码"} ·{" "}
            {price(t.amountFen)}
          </p>
        </div>
      </div>
      <div className="steps">
        {t.history?.map((x: Row, i: number) => (
          <div key={i}>
            <Check size={13} />
            {label[x.state]} <small>{date(x.createdAt, true)}</small>
          </div>
        ))}
      </div>
      {t.shipments?.map((x: Row) => (
        <p key={x.direction}>
          <Truck size={15} /> {x.direction === "RETURN" ? "寄回" : "补发"} ·{" "}
          {x.carrier} {x.trackingNo}
        </p>
      ))}
      {t.receipt && (
        <p>
          <FileText size={14} />{" "}
          {t.action === "RETURN" ? "退款凭证" : "签收凭证"} · {t.receipt}
        </p>
      )}
      {t.problem && <p className="note">{t.problem}</p>}
      {t.state === "WAIT_RETURN" && action && (
        <>
          <p className="note">请于 {date(t.dueAt, true)} 前寄回并登记物流。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              action(
                "shipments",
                Object.fromEntries(new FormData(e.currentTarget)),
              );
            }}
          >
            <div className="fields">
              <select name="carrier" aria-label="快递公司">
                {[
                  "顺丰速运",
                  "京东物流",
                  "中通快递",
                  "圆通速递",
                  "其他快递",
                ].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <input
                name="trackingNo"
                placeholder="请输入寄回单号"
                required
                pattern="[a-zA-Z0-9]{6,32}"
              />
            </div>
            <div className="actions">
              <button className="primary" disabled={busy}>
                登记寄回
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (confirm("撤销售后单并释放占用？"))
                    action("cancel", { reason: "用户主动撤销" });
                }}
              >
                <Undo2 size={14} /> 撤销售后
              </button>
            </div>
          </form>
        </>
      )}
      {consult && (
        <button className="text" onClick={() => consult(t.id)}>
          咨询此单进度 <ArrowRight size={15} />
        </button>
      )}
    </section>
  );
}
