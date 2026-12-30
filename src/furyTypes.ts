export interface CompMeta {
  name: string;
  id: string;
  revision: string;
  mass: string;
  function: string;
  group: 'structure' | 'rotating' | 'valvetrain' | 'turbo' | 'systems';
  moving: boolean;
  kind?: 'crank' | 'cam' | 'piston' | 'conrod' | 'valve' | 'turbo_wheel';
  vkind?: 'intake' | 'exhaust';
  cyl?: number;
  bank?: number;
  pin_phase?: number;
  firing_deg?: number;
  cyl_y?: number;
  explode: [number, number, number];
  home: [number, number, number];
}

export interface KinMeta {
  engine: { r_m: number; L_m: number; deck_m: number; cam_z_m: number };
  total_triangles: number;
  node_count: number;
  components: Record<string, CompMeta>;
}

export interface FeaMeshEntry {
  key: string;
  title: string;
  source_file: string;
  component: string;
  etype: string;
  nodes_total: number;
  elements_total: number;
  vertex_count: number;
  tri_count: number;
  size_mm: [number, number, number];
  load_label: string;
  material: string;
  yield_mpa: number;
  sf_p95: number;
  sf_p99: number;
  vm_max_mpa: number;
  vm_p99_mpa: number;
  vm_p95_mpa: number;
  disp_max_mm: number;
  status: string;
  note: string;
  modal_hz: number[];
  offsets: { pos: number; vm: number; disp: number; idx: number };
}

export interface FeaIndex {
  meshes: Record<string, FeaMeshEntry>;
}

export interface TelemetryData {
  meta: {
    engine: string;
    classification: string;
    displacement_calc_cc: number;
    displacement_in_cc: number;
    displacement_prompt_cc: number;
    bore_mm: number;
    stroke_mm: number;
    compression_ratio: number;
    rod_length_mm: number;
    crank_throw_mm: number;
    deck_height_mm: number;
    cam_z_mm: number;
    firing_order: string;
    published_evo_bhp: number;
    published_evo_nm: number;
  };
  thermo_summary: {
    rpm: number;
    boost_bar_abs: number;
    boost_psi_gauge: number;
    p_peak_bar: number;
    t_peak_k: number;
    t_exhaust_k: number;
    imep_bar: number;
    fmep_bar: number;
    bmep_bar: number;
    eta_ind_pct: number;
    eta_brk_pct: number;
    bsfc_g_kwh: number;
    power_ind_kw: number;
    power_brk_kw: number;
    power_brk_bhp: number;
    torque_nm: number;
  };
  thermo_cycle: {
    theta: number[];
    P_bar: number[];
    T_k: number[];
    V_cc: number[];
  };
  rpm_sweep: Array<{
    rpm: number;
    bhp: number;
    torque_nm: number;
    boost_psi: number;
    p_peak_bar: number;
  }>;
  mbd_summary: {
    rpm: number;
    peak_piston_vel_ms: number;
    peak_piston_acc_g: number;
    peak_rod_angle_deg: number;
    peak_gas_force_kn: number;
    peak_inertia_tensile_kn: number;
    peak_rod_pin_kn: number;
    mean_gas_torque_nm: number;
    min_in_clearance_mm: number;
    min_ex_clearance_mm: number;
    energy_balance_err_pct: number;
  };
  mbd_arrays: {
    theta: number[];
    piston_s_mm: number[];
    piston_v_ms: number[];
    piston_a_g: number[];
    rod_angle_deg: number[];
    pin_force_kn: number[];
    valve_in_mm: number[];
    valve_ex_mm: number[];
    torque_gas_nm: number[];
  };
  turbo_summary: {
    note: string;
    ic_effectiveness: number;
    peak_turbo_rpm: number;
    steady_boost_psi: number;
    t_comp_out_c: number;
    t_plenum_c: number;
  };
  turbo_transient: {
    t_s: number[];
    rpm_k: number[];
    boost_psi: number[];
  };
  rc2_conrod_materials: Array<{
    material: string;
    temp_c: number;
    sy_mpa: number;
    sf_y_p95: number;
    sf_y_p99: number;
    buckling_sf: number;
    goodman_sf_p95: number;
    pass_goodman: boolean;
  }>;
  rc1_convergence: {
    disp_delta_pct: number;
    p99_stress_delta_pct: number;
    p95_stress_delta_pct: number;
  };
  rc2_cad_audit: {
    block_rev: string;
    block_iron_kg: number;
    block_al_kg: number;
    pairs_clear: string;
    sweep_hits: number;
  };
  limitations: Array<{
    id: string;
    status: string;
    title: string;
    detail: string;
  }>;
}
