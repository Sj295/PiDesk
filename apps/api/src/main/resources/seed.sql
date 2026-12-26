insert into account(id,name,role) values ('U7','林晓','USER'),('U8','陈宇','USER'),('S1','许宁','SERVICE'),('S2','秦远','SERVICE'),('R1','周明','REVIEW'),('OP1','苏琪','OPS'),('OP2','顾晨','OPS');
insert into stock(sku,product,color,size,price,on_hand) values
('B-M','纯棉圆领 T 恤','黑色','M',12900,8),('B-L','纯棉圆领 T 恤','黑色','L',12900,1),('N-L','纯棉圆领 T 恤','藏青色','L',12900,3),
('N-M','纯棉圆领 T 恤','藏青色','M',12900,2),('J-M','轻量防风夹克','雾灰色','M',59900,3),('J-L','轻量防风夹克','雾灰色','L',59900,2);
insert into orders(id,owner_id,signed_at,ordered_at)
select orders.id,orders.owner_id,coalesce(fixed_at,now())-interval '1 hour'*orders.hours,coalesce(fixed_at,now())-interval '6 days'
from environment cross join (values ('O100','U7',72),('O200','U7',48),('O300','U8',36)) as orders(id,owner_id,hours);
insert into order_line(id,order_id,sku,paid_fen,bought) values ('L1','O100','B-M',12900,2),('L2','O200','J-M',59900,1),('L3','O300','B-M',12900,1);
insert into policy_version(id,revision,status,author,reviewer,starts_at,window_hours,review_fen,markdown,source)
values ('P3',3,'PUBLISHED','OP1','OP2','2026-01-01T00:00:00+08:00',168,50000,'# EX07 同款换货
签收后 168 小时内可申请同款同价换货。库存以提交时为准，换色须本人确认。
# RE07 退货退款
签收后 168 小时内可按明细部分退货，验收通过后按实付金额原路退款。
# RV01 人工复核
单次申请实付金额达到 500 元须人工复核。申请通过后请在 7 天内寄回商品。','PiDesk 服饰售后服务细则');
select setval('policy_version_revision_seq',3);
