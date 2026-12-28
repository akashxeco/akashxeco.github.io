export interface RingGrooveSpec {
  id: string;
  name: string;
  width_mm: number;
  depth_mm: number;
  z_min_mm: number;
  z_max_mm: number;
  root_radius_mm: number;
}

export interface FeatureZone {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  metrics: string[];
  cad_box: {
    x: [number, number];
    y: [number, number];
    z: [number, number];
  };
  camera: {
    pos: [number, number, number];
    target: [number, number, number];
  };
}

export interface PistonMetadata {
  schema_version: string;
  project: {
    name: string;
    viewer_title: string;
    component_id: string;
    revision: string;
    stage: string;
    cad_system: string;
    geometry_kernel: string;
    units: string;
    updated_date: string;
    public_cad_download_enabled: boolean;
    notes: string;
  };
  asset: {
    mesh_file: string;
    mesh_format: string;
    file_size_bytes: number;
    triangle_count: number;
    vertex_count: number;
    linear_deflection_mm: number;
    angular_deflection_rad: number;
    single_solid_mesh: boolean;
    mesh_watertight: boolean;
    mesh_non_manifolds: boolean;
    mesh_self_intersections: boolean;
    mesh_volume_mm3: number;
    mesh_bbox_mm: {
      x: [number, number];
      y: [number, number];
      z: [number, number];
      size_xyz: [number, number, number];
    };
  };
  measured_properties: {
    verification_source: string;
    piston_diameter_mm: number;
    overall_height_mm: number;
    wrist_pin_diameter_mm: number;
    compression_height_mm: number;
    pin_center_z_mm: number;
    crown_min_thickness_mm: number;
    crown_bowl_diameter_mm: number;
    crown_bowl_depth_mm: number;
    skirt_wall_thickness_mm: number;
    belt_inner_radius_mm: number;
    boss_rod_bay_width_mm: number;
    ring_groove_count: number;
    ring_grooves_mm: RingGrooveSpec[];
    oil_drain_holes: {
      count: number;
      diameter_mm: number;
      z_center_mm: number;
      angles_deg: number[];
    };
    underside_ribs: {
      bridge_count: number;
      thrust_gusset_count: number;
      thickness_mm: number;
      height_mm: number;
      z_min_mm: number;
      z_max_mm: number;
    };
    volume_mm3: number;
    volume_cm3: number;
    surface_area_mm2: number;
    surface_area_cm2: number;
    bounding_box_mm: {
      x_min: number;
      x_max: number;
      y_min: number;
      y_max: number;
      z_min: number;
      z_max: number;
      size_xyz: [number, number, number];
    };
    center_of_mass_mm: [number, number, number];
    topology: {
      solids: number;
      shells: number;
      faces: number;
      wires: number;
      edges: number;
      vertices: number;
    };
  };
  validation: {
    brep_valid: boolean;
    watertight_closed: boolean;
    single_solid: boolean;
    pin_bore_clear: boolean;
    all_ring_grooves_clear: boolean;
    all_oil_drains_open: boolean;
    stl_watertight: boolean;
    stl_non_manifolds: boolean;
    feature_count: number;
    features: { name: string; type: string }[];
  };
  design_assumptions: {
    material_alloy: string;
    assumed_density_g_cm3: number;
    estimated_mass_g: number;
    unresolved_items: string[];
  };
  feature_zones: FeatureZone[];
  revision_history: {
    revision: string;
    date: string;
    author: string;
    summary: string;
  }[];
}

export type ViewPreset = 'iso' | 'front' | 'rear' | 'left' | 'right' | 'top' | 'bottom';
export type SectionAxis = 'off' | 'x' | 'y' | 'z';

export interface RayProbeResult {
  cadPoint: [number, number, number];
  cadNormal: [number, number, number];
  radialMm: number;
  zoneId: string;
  zoneLabel: string;
}

export interface ReviewComment {
  id: string;
  author: string;
  role: string;
  category: 'Design' | 'Manufacturing' | 'FEA / Thermal' | 'Question';
  comment: string;
  createdAt: string;
  context?: string;
}
