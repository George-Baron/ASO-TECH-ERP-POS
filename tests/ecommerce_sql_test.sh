#!/bin/bash
# Tests supabase_ecommerce.sql on a local PostgreSQL with stand-ins for Supabase's roles (see stub in the header of this file's runner).
# Usage: PGHOST=/tmp/pgt PGPORT=5444 PGUSER=pgt bash tests/ecommerce_sql_test.sh   (database "ec" must exist with stub + supabase_ecommerce.sql loaded)
P="psql -q -t -A -v ON_ERROR_STOP=0 -d ec"; pass=0; fail=0
ok(){ if [ "$2" = "1" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1  [$3]"; fail=$((fail+1)); fi; }
q(){ $P -c "$1" 2>&1; }
A='00000000-0000-0000-0000-000000000001'; C='00000000-0000-0000-0000-000000000002'; M='00000000-0000-0000-0000-000000000003'
as(){ echo "set role $1; set test.uid='$2'; $3"; }
q "truncate web_orders, web_products; update web_config set enabled=false, delivery_fee=500, free_over=20000;" >/dev/null
O='{"client_key":"abcdefgh1","name":"Ada Obi","phone":"08031234567","address":"12 Marina Road","city":"Lagos","pay_method":"cod","items":[{"p":"P1","q":2}]}'
r=$(q "$(as anon '' "select place_order('$O'::jsonb)")"); ok "store closed by default" $([[ "$r" == *"closed"* ]]&&echo 1) "$r"
q "update web_config set enabled=true" >/dev/null
q "$(as authenticated $A "insert into web_products(id,name,price,stock,category) values ('P1','Rice 5kg',9000,10,'Food'),('P2','Soap',500,1,'Home'),('P3','Hidden',100,5,'X')")" >/dev/null
q "update web_products set visible=false where id='P3'" >/dev/null
r=$(q "$(as anon '' "select count(*) from web_products")"); ok "anon sees only visible products (2)" $([ "$r" = "2" ]&&echo 1) "$r"
r=$(q "$(as anon '' "select count(*) from web_orders")"); ok "anon cannot read orders" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "select count(*) from records")"); ok "anon cannot read ERP records" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "insert into web_orders(order_no,token,customer_name,phone,address,items,subtotal,total,pay_method) values ('X','Y','a','b','c','[]',0,0,'cod')")"); ok "anon cannot insert orders directly" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "update web_products set price=1")"); ok "anon cannot change prices" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as authenticated $C "insert into web_products(id,name,price) values ('Z','z',1)")"); ok "cashier cannot publish products" $([[ "$r" == *"row-level security"* ]]&&echo 1) "$r"
r=$(q "$(as authenticated $C "select count(*) from web_orders")"); ok "cashier sees no web orders" $([ "$r" = "0" ]&&echo 1) "$r"
r=$(q "$(as anon '' "select place_order('$O'::jsonb)")"); ok "order placed" $([[ "$r" == *WEB-000001* ]]&&echo 1) "$r"
tok=$(echo "$r" | sed -E 's/.*"token": "([0-9a-f]+)".*/\1/'); 
r=$(q "select total||'|'||delivery_fee||'|'||subtotal from web_orders"); ok "priced by server: 2x9000 + 500 delivery = 18500" $([ "$r" = "18500.00|500|18000.00" ]&&echo 1) "$r"
r=$(q "select stock from web_products where id='P1'"); ok "stock taken (10-2=8)" $([ "$r" = "8" ]&&echo 1) "$r"
r=$(q "$(as anon '' "select place_order('$O'::jsonb)")"); ok "double submit returns the same order" $([[ "$r" == *WEB-000001* && "$r" == *'"repeat": true'* ]]&&echo 1) "$r"
r=$(q "select count(*)||'|'||(select stock from web_products where id='P1') from web_orders"); ok "double submit took no extra stock" $([ "$r" = "1|8" ]&&echo 1) "$r"
T='{"client_key":"tamper001","name":"Ada Obi","phone":"08031234567","address":"12 Marina Road","pay_method":"cod","items":[{"p":"P1","q":1,"price":1,"name":"cheap"}]}'
r=$(q "$(as anon '' "select place_order('$T'::jsonb)")"); r2=$(q "select total from web_orders where client_key='tamper001'"); ok "client price ignored (total 9500)" $([ "$r2" = "9500.00" ]&&echo 1) "$r2"
S='{"client_key":"oversell01","name":"Bob Eze","phone":"08099999999","address":"5 Allen Avenue","pay_method":"cod","items":[{"p":"P2","q":2}]}'
r=$(q "$(as anon '' "select place_order('$S'::jsonb)")"); ok "oversell refused" $([[ "$r" == *"not available"* ]]&&echo 1) "$r"
S2='{"client_key":"oversell02","name":"Bob Eze","phone":"08099999999","address":"5 Allen Avenue","pay_method":"cod","items":[{"p":"P1","q":2},{"p":"P2","q":2}]}'
r=$(q "$(as anon '' "select place_order('$S2'::jsonb)")"); r2=$(q "select stock from web_products where id='P1'"); ok "failed order rolls back every line (P1 still 7)" $([ "$r2" = "7" ]&&echo 1) "$r2 / $r"
H='{"client_key":"hidden0001","name":"Bob Eze","phone":"08099999999","address":"5 Allen Avenue","pay_method":"cod","items":[{"p":"P3","q":1}]}'
r=$(q "$(as anon '' "select place_order('$H'::jsonb)")"); ok "hidden product cannot be ordered" $([[ "$r" == *"not available"* ]]&&echo 1) "$r"
for bad in '{"client_key":"badphone01","name":"A B","phone":"abc","address":"12 Marina Road","items":[{"p":"P1","q":1}]}' '{"client_key":"badqty0001","name":"A B","phone":"0803123456","address":"12 Marina Road","items":[{"p":"P1","q":-1}]}' '{"client_key":"badqty0002","name":"A B","phone":"0803123456","address":"12 Marina Road","items":[{"p":"P1","q":"1000"}]}' '{"client_key":"noitems001","name":"A B","phone":"0803123456","address":"12 Marina Road","items":[]}' '{"client_key":"short","name":"A B","phone":"0803123456","address":"12 Marina Road","items":[{"p":"P1","q":1}]}' '{"client_key":"badpay0001","name":"A B","phone":"0803123456","address":"12 Marina Road","pay_method":"gold","items":[{"p":"P1","q":1}]}'; do
  r=$(q "$(as anon '' "select place_order('$bad'::jsonb)")"); [[ "$r" == *ERROR* ]] && n=1 || n=0; ok "bad input refused: ${bad:0:40}" $n "$r"; done
r=$(q "select count(*) from web_orders"); ok "only the two good orders exist" $([ "$r" = "2" ]&&echo 1) "$r"
# rate limit: 5 per phone per hour
for i in 1 2 3 4 5 6; do q "$(as anon '' "select place_order('{\"client_key\":\"rate000$i\",\"name\":\"R R\",\"phone\":\"07011112222\",\"address\":\"Some street 1\",\"items\":[{\"p\":\"P1\",\"q\":1}]}'::jsonb)")" >/dev/null; done
r=$(q "select count(*) from web_orders where phone='07011112222'"); ok "rate limit: max 5 orders per phone per hour" $([ "$r" = "5" ]&&echo 1) "$r"
# tracking
r=$(q "$(as anon '' "select track_order('$tok')")"); ok "track by token works, shows no address or phone" $([[ "$r" == *WEB-000001* && "$r" != *Marina* && "$r" != *0803* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "select track_order('0000000000000000000000000000000')")"); ok "wrong token returns nothing" $([ -z "$r" ]&&echo 1) "$r"
# staff
id=$(q "select id from web_orders where order_no='WEB-000001'")
r=$(q "$(as authenticated $C "select web_set_status('$id','confirmed')")"); ok "cashier cannot change an order status" $([[ "$r" == *"Not allowed"* ]]&&echo 1) "$r"
r=$(q "$(as authenticated $M "select count(*) from web_orders")"); ok "sales manager can read orders" $([ "$r" -ge 2 ]&&echo 1) "$r"
r=$(q "$(as authenticated $M "update web_orders set total=1")"); ok "staff cannot edit orders directly" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as authenticated $M "select web_set_status('$id','delivered')")"); ok "cannot skip steps (new -> delivered)" $([[ "$r" == *"cannot become"* ]]&&echo 1) "$r"
q "$(as authenticated $M "select web_set_status('$id','confirmed','DO-0001','CUST1')")" >/dev/null; r=$(q "select status||erp_do from web_orders where id='$id'"); ok "confirm links the delivery order" $([ "$r" = "confirmedDO-0001" ]&&echo 1) "$r"
r=$(q "$(as authenticated $M "select web_set_status('$id','new')")"); ok "cannot go backwards" $([[ "$r" == *"cannot become"* ]]&&echo 1) "$r"
id2=$(q "select id from web_orders where client_key='tamper001'"); before=$(q "select stock from web_products where id='P1'")
q "$(as authenticated $M "select web_set_status('$id2','cancelled')")" >/dev/null; after=$(q "select stock from web_products where id='P1'"); ok "cancelling a new order returns its stock (+1)" $([ "$after" = "$((before+1))" ]&&echo 1) "$before->$after"
r=$(q "$(as authenticated $M "select web_set_status('$id2','cancelled')")"); ok "cannot cancel twice (no double stock return)" $([[ "$r" == *"cannot become"* ]]&&echo 1) "$r"
r=$(q "$(as authenticated $M "select * from web_open_qty()")"); ok "open web quantity visible to staff" $([[ "$r" == P1* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "select * from web_open_qty()")"); ok "anon cannot see open quantities" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
# payments
P2='{"client_key":"paystack001","name":"Cy Ade","phone":"08155555555","address":"7 Broad Street","pay_method":"paystack","items":[{"p":"P1","q":1}]}'
q "$(as anon '' "select place_order('$P2'::jsonb)")" >/dev/null; no=$(q "select order_no from web_orders where client_key='paystack001'")
r=$(q "$(as authenticated $A "select mark_paid('$no','ref1',950000)")"); ok "staff cannot call mark_paid" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as anon '' "select mark_paid('$no','ref1',950000)")"); ok "anon cannot call mark_paid" $([[ "$r" == *"permission denied"* ]]&&echo 1) "$r"
r=$(q "$(as service_role '' "select mark_paid('$no','ref1',100)")"); ok "wrong amount marks the order failed" $([[ "$r" == *"amount mismatch"* ]]&&echo 1) "$r"
q "update web_orders set pay_status='unpaid' where order_no='$no'" >/dev/null
r=$(q "$(as service_role '' "select mark_paid('$no','ref1',950000)")"); ok "correct amount marks it paid" $([[ "$r" == *ok* ]]&&echo 1) "$r"
r=$(q "$(as service_role '' "select mark_paid('$no','ref1',950000)")"); ok "second webhook call is harmless" $([[ "$r" == *"already paid"* ]]&&echo 1) "$r"
r=$(q "$(as service_role '' "select mark_paid('WEB-000001','r',1850000)")"); ok "cash-on-delivery order cannot be marked paid by card" $([[ "$r" == *"not a card"* ]]&&echo 1) "$r"
# free delivery over threshold
q "update web_products set stock=100 where id='P1'" >/dev/null
r=$(q "$(as anon '' "select place_order('{\"client_key\":\"freeship001\",\"name\":\"Di Ola\",\"phone\":\"08166666666\",\"address\":\"9 Long Road\",\"items\":[{\"p\":\"P1\",\"q\":3}]}'::jsonb)")"); r2=$(q "select delivery_fee from web_orders where client_key='freeship001'"); ok "free delivery above threshold" $([ "$r2" = "0" ]&&echo 1) "$r2"
echo "passed $pass failed $fail"
