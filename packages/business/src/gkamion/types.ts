export type GkamionAdminConfig = {
  apiBaseUrl: string
  username: string
  password: string
  cabinetBaseUrl: string
}

export type GkamionCustomerRow = {
  id?: number | string
  name?: string | null
  family_name?: string | null
  email?: string | null
  contact?: {
    phone?: string | null
    cell_phone?: string | null
  } | null
}
