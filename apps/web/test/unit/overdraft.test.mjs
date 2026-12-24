import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { command } from "../../src/app/overdrafts/schema.ts";

const request = (input, facility = randomUUID()) => command.safeParse({
  id: randomUUID(), facility, version: facility ? "1:0" : "0",
  input: { day: "2025-01-01", note: "", ...input },
});
test("C149 keeps exact integer VND, rejects signed, fractional and oversized input", () => {
  const draw = amount => request({ kind: "DRAW", amount });
  assert.equal(draw("9.223.372.036.854.775.807").data.input.amount, "9223372036854775807");
  for (const value of ["9223372036854775808","0","2.3","-12","1e3","1,2",3,""]) assert.equal(draw(value).success,false);
  assert.equal(request({kind:"DRAW",amount:"1",target:randomUUID()}).success,false);
});
test("C149 opening requires explicit terms, no default interest or grace", () => {
  const open = { kind:"OPEN", bank:randomUUID(), product:"MYCASH", amount:"1.000", rate:"7,1500000001", basis:"360", grace:"0" };
  assert.equal(request(open,null).data.input.rate,"7.1500000001");
  assert.equal(request(open).success,false);
  for (const bad of [{grace:""}, {grace:"367"}, {rate:"100.0000000001"}, {basis:"364"}, {rate:"2.12345678901"}])
    assert.equal(request({...open,...bad},null).success,false);
});
test("C149 notice month independent of period, unknown total distinct from zero", () => {
  const period = { kind:"STATEMENT", through:"2025-01-30",month:"2025-02" };
  assert.equal(request(period).data.input.month,"2025-02-01");
  assert.equal(request(period).data.input.total,undefined);
  assert.equal(request({...period,total:"0"}).data.input.total,"0");
  for (const bad of [{month:"2025-13"},{through:"2024-01-01"},{reminder:"2025-01-05"},
    {reminder:"2025-01-05",due:"2025-01-04"}]) assert.equal(request({...period,...bad}).success,false);
});
test("C149 line requires reference, reversal requires reason and target", () => {
  const payment = { kind:"AUTO_PAYMENT",statement:randomUUID(),amount:"500" };
  assert.equal(request(payment).success,false);
  assert.equal(request({...payment,reference:"TX1"}).success,true);
  for (const kind of ["REVERSE","UNDO_LINE"]) {
    assert.equal(request({kind,target:randomUUID(),note:" "}).success,false);
    assert.equal(request({kind,note:"test"}).success,false);
    assert.equal(request({kind,target:randomUUID(),note:"test"}).success,true);
  }
});
