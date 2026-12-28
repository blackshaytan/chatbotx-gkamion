export type GkamionAdminConfig = {
  apiBaseUrl: string
  username: string
  password: string
  cabinetBaseUrl: string
}

export type GkamionCustomerRow = {
  id?: number | string
  email?: string | null
  contact?: {
    phone?: string | null
    cell_phone?: string | null
  } | null
}
