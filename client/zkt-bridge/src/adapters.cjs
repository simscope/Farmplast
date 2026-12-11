"use strict";
const { fail } = require("./core.cjs");
const {isDeepStrictEqual}=require('node:util');
function supabaseAdapter(client, plant = 'NJ', commonAttendance=false) {
  const queueStatus = commonAttendance ? 'pending_attendance' : plant === 'PA' ? 'pending_pa' : 'pending';
  const unwrap = async (q) => {
    const { data, error } = await q;
    if (error) throw error;
    return data;
  };
  return {
    pending: async (signal) =>
      (
        await unwrap(
          client
            .from("zkt_bridge_commands")
            .select("id,command,payload,created_at")
            .eq("status", queueStatus)
            .order("created_at", { ascending: true })
            .limit(1)
            .abortSignal(signal),
        )
      )?.[0] || null,
    claim: async (id, pickedAt, signal) =>
      !!(
        await unwrap(
          client
            .from("zkt_bridge_commands")
            .update({ status: "running", picked_at: pickedAt, error: null })
            .eq("id", id)
            .eq("status", queueStatus)
            .select("id")
            .abortSignal(signal),
        )
      )?.length,
    finish: async (id, pickedAt, terminal, signal) =>
      unwrap(
        client
          .from("zkt_bridge_commands")
          .update(terminal)
          .eq("id", id)
          .eq("status", "running")
          .eq("picked_at", pickedAt)
          .select("id")
          .abortSignal(signal),
      ),
    employee: (id, signal) =>
      unwrap(
        client
          .from("employees")
          .select(
            "id,employee_number,plant_location,first_name,last_name,active,zkt_user_id,zkt_name,zkt_password,zkt_card_number,zkt_privilege,zkt_enabled,zkt_sync_status",
          )
          .eq("id", id)
          .single()
          .abortSignal(signal),
      ),
    employeeStatus: (id, patch, signal) =>
      unwrap(
        client.from("employees").update(patch).eq("id", id).abortSignal(signal),
      ),
    attendance: (rows, signal) =>
      unwrap(
        client
          .from("zkt_attendance_logs")
          .upsert(rows, {
            onConflict: "employee_number,punch_time",
            ignoreDuplicates: true,
          })
          .abortSignal(signal),
      ),
    processAttendance: (signal) =>
      unwrap(
        client.rpc("process_zkt_attendance_to_work_logs").abortSignal(signal),
      ),
    validateAssignment: (employeeId,deviceKey,serial,signal) => unwrap(client.rpc('validate_zkt_assignment_sync',{
      p_employee_id:employeeId,p_device_key:deviceKey,p_serial_number:serial,
    }).abortSignal(signal)),
    confirmAssignments: (deviceKey,serial,users,signal) => unwrap(client.rpc('confirm_zkt_assignment_readback',{
      p_device_key:deviceKey,p_serial_number:serial,p_users:users,
    }).abortSignal(signal)),
    importBatch: (deviceKey,serial,events,signal) => unwrap(client.rpc('ingest_zkt_attendance_batch',{
      p_device_key:deviceKey,p_serial_number:serial,p_events:events,
    }).abortSignal(signal)),
    identityAttendance: (deviceKey,serial,rows,signal) => unwrap(client.rpc('ingest_zkt_identity_events',{
      p_device_key:deviceKey,p_serial_number:serial,p_events:rows,
    }).abortSignal(signal)),
    claimIntegration: (id,deviceKey,signal) => unwrap(client.rpc('claim_employee_integration',{
      p_operation_id:id,p_device_key:deviceKey,
    }).abortSignal(signal)),
    finishIntegration: async (id,claimToken,result,signal) => {
      try{return await unwrap(client.rpc('finish_employee_integration',{
        p_operation_id:id,p_claim_token:claimToken,p_result:result,
      }).abortSignal(signal));}
      catch(error){
        // The response may have been lost after PostgreSQL committed. Verify
        // this exact claim/proof rather than repeating a physical SDK action.
        let saved;
        try{saved=await unwrap(client.from('employee_integration_operations').select('id,status,claim_token,result')
          .eq('id',id).single().abortSignal(signal));}catch{throw error;}
        if(saved?.id===id && saved.claim_token===claimToken && saved.status===(result?.ok===true?'succeeded':'failed') && isDeepStrictEqual(saved.result,result))return saved;
        throw error;
      }
    },
  };
}
function memoryAdapter() {
  const rows = [],
    transitions = [],
    saved = [];
  let updates = 0;
  return {
    rows,
    transitions,
    saved,
    get updates() {
      return updates;
    },
    pending: async () => rows.find((r) => r.status === "pending") || null,
    claim: async (id, pickedAt) => {
      const r = rows.find((r) => r.id === id && r.status === "pending");
      if (!r) return false;
      Object.assign(r, { status: "running", picked_at: pickedAt });
      transitions.push("running");
      return true;
    },
    finish: async (id, pickedAt, t) => {
      const r = rows.find(
        (r) =>
          r.id === id && r.status === "running" && r.picked_at === pickedAt,
      );
      if (r) {
        Object.assign(r, t);
        transitions.push(t.status);
      }
      return r ? [{ id }] : [];
    },
    employee: async (id) => ({
      id,
      employee_number: 90001,
      first_name: "Offline",
      last_name: "Fixture",
      active: true,
      zkt_enabled: true,
      zkt_privilege: 0,
    }),
    employeeStatus: async () => {
      updates++;
    },
    attendance: async (batch) => saved.push(...batch),
    processAttendance: async () => ({ ok: true, offline: true }),
  };
}
async function mockSdk(request, { signal } = {}) {
  if (signal?.aborted) throw fail("Offline SDK aborted", "SDK_TIMEOUT");
  if (request.operation === "test")
    return {
      ok: true,
      message: "ZKT official SDK connection OK",
      device: { ip: request.ip, port: request.port, machine: request.machine },
      info: {
        userCount: 0,
        logCount: 0,
        serialNumber: "OFFLINE",
        firmware: "MOCK",
      },
    };
  if (request.operation === "sync_one_employee") {
    const { password, ...u } = request.user;
    return {
      ok: true,
      message: "SSR_SetUserInfo OK",
      errorCode: 0,
      user: { ...u, passwordSet: !!password },
      sdk: { cardResult: true, setResult: true, refreshResult: true },
    };
  }
  return {
    ok: true,
    message: "Attendance logs read OK",
    logs: [],
    count: 0,
    errorCode: 0,
  };
}
module.exports = { supabaseAdapter, memoryAdapter, mockSdk };
