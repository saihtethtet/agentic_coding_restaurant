import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export interface StaffUser {
  id: number;
  name: string;
  email: string;
  role: 'owner' | 'manager' | 'barista' | 'cashier';
}

@Injectable({ providedIn: 'root' })
export class CafeApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = 'http://localhost:4000/api';
  readonly token = signal<string | null>(localStorage.getItem('cafe_token'));
  readonly user = signal<StaffUser | null>(this.readUser());

  private readUser(): StaffUser | null {
    try {
      const value = localStorage.getItem('cafe_user');
      return value ? JSON.parse(value) as StaffUser : null;
    } catch {
      return null;
    }
  }

  async login(email: string, password: string): Promise<void> {
    const result = await firstValueFrom(this.http.post<{ token: string; user: StaffUser }>(`${this.baseUrl}/auth/login`, { email, password }));
    localStorage.setItem('cafe_token', result.token);
    localStorage.setItem('cafe_user', JSON.stringify(result.user));
    this.token.set(result.token);
    this.user.set(result.user);
  }

  logout(): void {
    localStorage.removeItem('cafe_token');
    localStorage.removeItem('cafe_user');
    this.token.set(null);
    this.user.set(null);
  }

  async get<T>(path: string): Promise<T> { return this.request<T>('GET', path); }
  async post<T>(path: string, body: unknown): Promise<T> { return this.request<T>('POST', path, body); }
  async patch<T>(path: string, body: unknown): Promise<T> { return this.request<T>('PATCH', path, body); }
  async delete(path: string): Promise<void> { await this.request<void>('DELETE', path); }

  message(error: unknown, fallback: string): string {
    if (error instanceof HttpErrorResponse) {
      if (typeof error.error?.error === 'string') return error.error.error;
      if (error.status === 0) return 'Could not reach the cafe server. Check that the API is running.';
      if (error.status === 401) return 'Your session has expired. Please sign in again.';
    }
    return fallback;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = new HttpHeaders(this.token() ? { Authorization: `Bearer ${this.token()}` } : {});
    try {
      return await firstValueFrom(this.http.request<T>(method, `${this.baseUrl}/${path}`, { body, headers }));
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401 && path !== 'auth/login') this.logout();
      throw error;
    }
  }
}
